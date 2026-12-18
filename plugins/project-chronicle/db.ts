import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";
import type {
  ProjectChronicleDocument,
  ThreadBacklink,
} from "./shared/contract.js";
import {
  extractBacklinksFromHtml,
  type ExtractedBacklink,
} from "./shared/doc-html.js";

const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS chronicle_project_meta (
    project_id TEXT PRIMARY KEY,
    intro TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chronicle_modules (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL,
    collapsed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chronicle_modules_project_order
    ON chronicle_modules (project_id, sort_order, created_at)`,
  `CREATE TABLE IF NOT EXISTS chronicle_entries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    module_id TEXT NOT NULL,
    thread_id TEXT,
    sentence TEXT NOT NULL,
    user_edited INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (module_id) REFERENCES chronicle_modules(id) ON DELETE CASCADE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_chronicle_entries_project_thread
    ON chronicle_entries (project_id, thread_id)
    WHERE thread_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_chronicle_entries_module_order
    ON chronicle_entries (module_id, sort_order, created_at)`,
  `CREATE TABLE IF NOT EXISTS chronicle_documents (
    project_id TEXT PRIMARY KEY,
    content_html TEXT NOT NULL DEFAULT '',
    collapsed_headings_json TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chronicle_backlinks (
    session_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    heading_title TEXT NOT NULL,
    sentence TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chronicle_backlinks_project
    ON chronicle_backlinks (project_id)`,
];

interface DocumentRow {
  project_id: string;
  content_html: string;
  collapsed_headings_json: string;
  version: number;
  updated_at: number;
}

interface BacklinkRow {
  project_id: string;
  heading_title: string;
  session_id: string;
  sentence: string;
}

function parseCollapsedKeys(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export interface ChronicleStore {
  getDocument(projectId: string): ProjectChronicleDocument | null;
  saveDocument(args: {
    projectId: string;
    contentHtml: string;
    collapsedHeadingKeys?: readonly string[];
    now?: number;
  }): {
    document: ProjectChronicleDocument;
    affectedSessionIds: string[];
  };
  setCollapsedHeadingKeys(
    projectId: string,
    keys: readonly string[],
    now?: number,
  ): string[];
  getThreadBacklink(sessionId: string): ThreadBacklink | null;
  deleteBacklink(sessionId: string): string | null;
  transaction<T>(operation: () => T): T;
}

export function createChronicleStore(bb: BbPluginApi): ChronicleStore {
  const db: Database.Database = bb.storage.database();
  db.pragma("foreign_keys = ON");
  bb.storage.migrate(db, MIGRATIONS);

  const selectDocStmt = db.prepare(
    `SELECT * FROM chronicle_documents WHERE project_id = ?`,
  );
  const upsertDocStmt = db.prepare(
    `INSERT INTO chronicle_documents (project_id, content_html, collapsed_headings_json, version, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
       content_html = excluded.content_html,
       collapsed_headings_json = excluded.collapsed_headings_json,
       version = excluded.version,
       updated_at = excluded.updated_at`,
  );
  const updateCollapsedStmt = db.prepare(
    `UPDATE chronicle_documents
     SET collapsed_headings_json = ?, updated_at = ?
     WHERE project_id = ?`,
  );
  const selectProjectBacklinkIdsStmt = db.prepare(
    `SELECT session_id FROM chronicle_backlinks WHERE project_id = ?`,
  );
  const deleteProjectBacklinksStmt = db.prepare(
    `DELETE FROM chronicle_backlinks WHERE project_id = ?`,
  );
  const upsertBacklinkStmt = db.prepare(
    `INSERT INTO chronicle_backlinks (session_id, project_id, heading_title, sentence, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       project_id = excluded.project_id,
       heading_title = excluded.heading_title,
       sentence = excluded.sentence,
       updated_at = excluded.updated_at`,
  );
  const selectBacklinkStmt = db.prepare(
    `SELECT project_id, heading_title, session_id, sentence
     FROM chronicle_backlinks
     WHERE session_id = ?`,
  );
  const deleteSingleBacklinkStmt = db.prepare(
    `DELETE FROM chronicle_backlinks WHERE session_id = ?`,
  );

  function toDocument(row: DocumentRow): ProjectChronicleDocument {
    return {
      projectId: row.project_id,
      contentHtml: row.content_html,
      collapsedHeadingKeys: parseCollapsedKeys(row.collapsed_headings_json),
      version: row.version,
      updatedAt: row.updated_at,
    };
  }

  function getDocument(projectId: string): ProjectChronicleDocument | null {
    const row = selectDocStmt.get(projectId) as DocumentRow | undefined;
    return row ? toDocument(row) : null;
  }

  function replaceProjectBacklinks(
    projectId: string,
    backlinks: readonly ExtractedBacklink[],
    now: number,
  ): string[] {
    const previousRows = selectProjectBacklinkIdsStmt.all(projectId) as Array<{
      session_id: string;
    }>;
    const affected = new Set<string>(previousRows.map((row) => row.session_id));
    deleteProjectBacklinksStmt.run(projectId);
    for (const link of backlinks) {
      affected.add(link.sessionId);
      upsertBacklinkStmt.run(
        link.sessionId,
        projectId,
        link.headingTitle,
        link.sentence,
        now,
      );
    }
    return [...affected];
  }

  function saveDocument(args: {
    projectId: string;
    contentHtml: string;
    collapsedHeadingKeys?: readonly string[];
    now?: number;
  }): {
    document: ProjectChronicleDocument;
    affectedSessionIds: string[];
  } {
    const now = args.now ?? Date.now();
    const run = db.transaction(() => {
      const existing = getDocument(args.projectId);
      const nextCollapsed =
        args.collapsedHeadingKeys !== undefined
          ? [...new Set(args.collapsedHeadingKeys)]
          : (existing?.collapsedHeadingKeys ?? []);
      const nextVersion = (existing?.version ?? 0) + 1;
      upsertDocStmt.run(
        args.projectId,
        args.contentHtml,
        JSON.stringify(nextCollapsed),
        nextVersion,
        now,
      );
      const backlinks = extractBacklinksFromHtml(
        args.projectId,
        args.contentHtml,
      );
      const affectedSessionIds = replaceProjectBacklinks(
        args.projectId,
        backlinks,
        now,
      );
      return {
        document: {
          projectId: args.projectId,
          contentHtml: args.contentHtml,
          collapsedHeadingKeys: nextCollapsed,
          version: nextVersion,
          updatedAt: now,
        },
        affectedSessionIds,
      };
    });
    return run();
  }

  return {
    getDocument,
    saveDocument,
    setCollapsedHeadingKeys(projectId, keys, now = Date.now()) {
      const deduped = [...new Set(keys)];
      const existing = getDocument(projectId);
      if (!existing) {
        upsertDocStmt.run(projectId, "", JSON.stringify(deduped), 1, now);
      } else {
        updateCollapsedStmt.run(JSON.stringify(deduped), now, projectId);
      }
      return deduped;
    },
    getThreadBacklink(sessionId) {
      const row = selectBacklinkStmt.get(sessionId) as BacklinkRow | undefined;
      if (!row) return null;
      return {
        projectId: row.project_id,
        headingTitle: row.heading_title,
        sessionId: row.session_id,
        sentence: row.sentence,
      };
    },
    deleteBacklink(sessionId) {
      const row = selectBacklinkStmt.get(sessionId) as BacklinkRow | undefined;
      if (!row) return null;
      deleteSingleBacklinkStmt.run(sessionId);
      return row.project_id;
    },
    transaction<T>(operation: () => T): T {
      return db.transaction(operation)();
    },
  };
}
