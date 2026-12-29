// The database as version 0.6 made it, to test that an update keeps it.
export const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  // One row per email address, with its Telegram topic.
  `CREATE TABLE IF NOT EXISTS senders (address TEXT PRIMARY KEY, name TEXT NOT NULL, topic INTEGER,
    last_mail TEXT, last_date INTEGER NOT NULL DEFAULT 0, shown_thread TEXT,
    card INTEGER, avatar TEXT, avatar_checked INTEGER NOT NULL DEFAULT 0)`,
  'CREATE INDEX IF NOT EXISTS senders_topic ON senders (topic)',
  // Mail already handled. "meta" holds only what links it to topics, see slim().
  'CREATE TABLE IF NOT EXISTS mails (id TEXT PRIMARY KEY, address TEXT NOT NULL, thread TEXT NOT NULL, date INTEGER NOT NULL, meta TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS mails_thread ON mails (thread, date)',
  // Which email a Telegram message shows.
  'CREATE TABLE IF NOT EXISTS shown (tg_id INTEGER PRIMARY KEY, mail TEXT NOT NULL, topic INTEGER)',
  'CREATE INDEX IF NOT EXISTS shown_mail ON shown (mail)',
  // Work waiting to be posted in Telegram.
  `CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, mail TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL DEFAULT 0, UNIQUE (kind, mail, data))`,
  // Emails being written. States: writing, held, sending, sent, undone, failed, unsure.
  `CREATE TABLE IF NOT EXISTS drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL, reply_to TEXT, subject TEXT NOT NULL,
    reply_all INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, send_at INTEGER, notice INTEGER, dirty INTEGER NOT NULL DEFAULT 1,
    reason TEXT NOT NULL DEFAULT '', changed INTEGER NOT NULL, head TEXT)`,
  'CREATE INDEX IF NOT EXISTS drafts_state ON drafts (state)',
  'CREATE TABLE IF NOT EXISTS parts (tg_id INTEGER PRIMARY KEY, draft INTEGER NOT NULL, text TEXT NOT NULL, file TEXT)',
  // Which row of "senders" stands for another address. "@example.com" means all automatic senders there. "topic" is the one it had before.
  'CREATE TABLE IF NOT EXISTS aliases (id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, topic INTEGER)',
  // Topics whose mail arrives in another topic now.
  'CREATE TABLE IF NOT EXISTS closed (topic INTEGER PRIMARY KEY, owner TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY, tries INTEGER NOT NULL, done INTEGER NOT NULL, at INTEGER NOT NULL)',
];
