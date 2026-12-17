export const migrations = [
  `CREATE TABLE todo_items (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('inbox', 'focus', 'later', 'waiting')),
      notes TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '',
      proposal_reason TEXT,
      completed_at TEXT,
      sort_order REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  `CREATE INDEX todo_items_open_bucket ON todo_items(completed_at, bucket, sort_order, seq)`,
  `CREATE TABLE todo_threads (
      item_seq INTEGER NOT NULL,
      thread_id TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      linked_at TEXT NOT NULL,
      PRIMARY KEY (item_seq, thread_id)
    )`,
  `CREATE INDEX todo_threads_thread ON todo_threads(thread_id)`,
  `CREATE TABLE todo_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_seq INTEGER NOT NULL,
      text TEXT NOT NULL,
      thread_id TEXT,
      created_at TEXT NOT NULL
    )`,
  `CREATE INDEX todo_logs_item ON todo_logs(item_seq, id DESC)`,
  `CREATE TABLE IF NOT EXISTS todo_list_meta (
      list_name TEXT PRIMARY KEY,
      color TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS todo_revisions (
      rev INTEGER PRIMARY KEY AUTOINCREMENT,
      item_seq INTEGER NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      summary TEXT NOT NULL,
      before_snapshot TEXT,
      after_snapshot TEXT,
      undone_at TEXT,
      created_at TEXT NOT NULL
    )`,
  `CREATE INDEX IF NOT EXISTS todo_revisions_item ON todo_revisions(item_seq, rev DESC)`,
  `CREATE TABLE IF NOT EXISTS todo_suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_seq INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('complete', 'update')),
      patch_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_threads_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    )`,
  `CREATE INDEX IF NOT EXISTS todo_suggestions_pending ON todo_suggestions(status, item_seq, kind)`,
];
