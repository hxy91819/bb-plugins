import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type BridgeDatabase = ReturnType<BbPluginApi["storage"]["database"]>;

const MIGRATIONS: string[] = [
  `CREATE TABLE tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER,
    last_used_at INTEGER
  )`,
  `CREATE TABLE files (
    id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE events (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    thread_id TEXT,
    project_id TEXT,
    origin_tag TEXT,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE subscriptions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    events_json TEXT NOT NULL,
    thread_id TEXT,
    template TEXT NOT NULL,
    headers_json TEXT NOT NULL,
    hmac_secret TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_id TEXT NOT NULL,
    event_cursor INTEGER NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER,
    last_status_code INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL,
    UNIQUE(subscription_id, event_cursor)
  )`,
  `CREATE TABLE owned_threads (
    thread_id TEXT NOT NULL,
    token_id TEXT NOT NULL,
    origin_tag TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, token_id)
  )`,
];

export function openBridgeDatabase(bb: BbPluginApi): BridgeDatabase {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  return db;
}
