// One database can hold several people, so every row says whose it is. A bot that only one person uses keeps theirs as 0.
const USER = 'user INTEGER NOT NULL';
/** Each table: its columns after "user", and how its rows are told apart. */
const TABLES = {
  kv: { columns: ['k TEXT NOT NULL', 'v TEXT NOT NULL'], key: 'PRIMARY KEY (user, k)' },
  // One row per email address, with its Telegram topic.
  senders: {
    columns: ['address TEXT NOT NULL', 'name TEXT NOT NULL', 'topic INTEGER', 'last_mail TEXT', 'last_date INTEGER NOT NULL DEFAULT 0',
      'shown_thread TEXT', 'card INTEGER', 'avatar TEXT', 'avatar_checked INTEGER NOT NULL DEFAULT 0'],
    key: 'PRIMARY KEY (user, address)',
  },
  // Mail already handled. "meta" holds only what links it to topics, see slim().
  mails: { columns: ['id TEXT NOT NULL', 'address TEXT NOT NULL', 'thread TEXT NOT NULL', 'date INTEGER NOT NULL', 'meta TEXT NOT NULL'], key: 'PRIMARY KEY (user, id)' },
  // Which email a Telegram message shows.
  shown: { columns: ['tg_id INTEGER NOT NULL', 'mail TEXT NOT NULL', 'topic INTEGER'], key: 'PRIMARY KEY (user, tg_id)' },
  // Work waiting to be posted in Telegram.
  inbox: {
    columns: ['seq INTEGER PRIMARY KEY AUTOINCREMENT', 'kind TEXT NOT NULL', 'mail TEXT NOT NULL', "data TEXT NOT NULL DEFAULT ''",
      'attempts INTEGER NOT NULL DEFAULT 0', 'not_before INTEGER NOT NULL DEFAULT 0'],
    key: 'UNIQUE (user, kind, mail, data)',
  },
  // Emails being written. States: writing, held, sending, sent, undone, failed, unsure.
  drafts: {
    columns: ['id INTEGER PRIMARY KEY AUTOINCREMENT', 'address TEXT NOT NULL', 'reply_to TEXT', 'subject TEXT NOT NULL', 'reply_all INTEGER NOT NULL DEFAULT 0',
      'state TEXT NOT NULL', 'send_at INTEGER', 'notice INTEGER', 'dirty INTEGER NOT NULL DEFAULT 1', "reason TEXT NOT NULL DEFAULT ''",
      'changed INTEGER NOT NULL', 'head TEXT'],
  },
  parts: { columns: ['tg_id INTEGER NOT NULL', 'draft INTEGER NOT NULL', 'text TEXT NOT NULL', 'file TEXT'], key: 'PRIMARY KEY (user, tg_id)' },
  // Which row of "senders" stands for another address. "@example.com" means all automatic senders there. "topic" is the one it had before.
  aliases: { columns: ['id INTEGER PRIMARY KEY AUTOINCREMENT', 'address TEXT NOT NULL', 'owner TEXT NOT NULL', 'topic INTEGER'], key: 'UNIQUE (user, address)' },
  // Topics whose mail arrives in another topic now.
  closed: { columns: ['topic INTEGER NOT NULL', 'owner TEXT NOT NULL'], key: 'PRIMARY KEY (user, topic)' },
  updates: { columns: ['id INTEGER NOT NULL', 'tries INTEGER NOT NULL', 'done INTEGER NOT NULL', 'at INTEGER NOT NULL'], key: 'PRIMARY KEY (user, id)' },
};
const INDEXES = ['senders (user, topic)', 'mails (user, thread, date)', 'shown (user, mail)', 'drafts (user, state)'];

const create = (name, { columns, key }) => `CREATE TABLE IF NOT EXISTS ${name} (${[USER, ...columns, ...(key ? [key] : [])].join(', ')})`;
const has = (db, table, column) => db.exec(`SELECT ${column} FROM ${table} LIMIT 1`).then(() => true, () => false);

/** Every table that holds something of one person. */
export const TABLE_NAMES = Object.keys(TABLES);

/**
 * The only way to the data of one person: every query has to say "$me" where it means them.
 * A query that forgets to is refused, so that it can't reach everybody's rows.
 */
export function scoped(db, user) {
  if (!Number.isSafeInteger(user)) throw new Error('Not an account number');
  return {
    exec(query, params) {
      if (!query.includes('$me')) throw new Error(`A query that names no account: ${query}`);
      return db.exec(query.replaceAll('$me', String(user)), params);
    },
  };
}

/** Before version 0.7 there was one person, and no table said whose a row is. */
async function addOwner(db, name, table) {
  const columns = table.columns.map((column) => column.split(' ')[0]);
  // Databases from before version 0.2 lack some of them.
  for (const [i, column] of columns.entries()) {
    if (!(await has(db, name, column))) await db.exec(`ALTER TABLE ${name} ADD COLUMN ${table.columns[i]}`);
  }
  await db.exec(`ALTER TABLE ${name} RENAME TO ${name}_before`);
  await db.exec(create(name, table));
  await db.exec(`INSERT INTO ${name} (user, ${columns.join(', ')}) SELECT 0, ${columns.join(', ')} FROM ${name}_before ORDER BY rowid`);
  await db.exec(`DROP TABLE ${name}_before`);
}

/** Takes the whole database, not one person's part of it. */
export async function createTables(db) {
  for (const [name, table] of Object.entries(TABLES)) {
    // An upgrade that stopped half way left the old rows aside. They are the ones that count.
    if (await has(db, `${name}_before`, '1')) {
      await db.exec(`DROP TABLE IF EXISTS ${name}`);
      await db.exec(`ALTER TABLE ${name}_before RENAME TO ${name}`);
    }
    await db.exec(create(name, table));
    if (!(await has(db, name, 'user'))) await addOwner(db, name, table);
  }
  // Indexes of the old tables went with them.
  for (const [i, on] of INDEXES.entries()) await db.exec(`CREATE INDEX IF NOT EXISTS by_user_${i} ON ${on}`);
  // Earlier versions kept all headers.
  for (const { user, id, meta } of await db.exec(`SELECT user, id, meta FROM mails WHERE meta LIKE '%"subject":%'`)) {
    const me = (await createKv(scoped(db, user)).get('me')) ?? [];
    await db.exec('UPDATE mails SET meta = ? WHERE user = ? AND id = ?', [JSON.stringify(slim(JSON.parse(meta), me)), user, id]);
  }
}

/** What is kept of a handled email: its ID, its direction and who is on the other side. No subject and no text. */
export function slim({ messageId, outgoing, from, to, cc, bcc }, me = []) {
  if (!outgoing) return { messageId, outgoing, people: [from] };
  // Of mail that the owner sent, only the recipient who decides its topic.
  const everyone = [...to, ...cc, ...bcc];
  const other = everyone.find((p) => !me.includes(p.address)) ?? everyone[0] ?? from;
  return { messageId, outgoing, people: [{ name: '', address: other.address }] };
}

export function createKv(db) {
  return {
    async get(key) {
      const [row] = await db.exec('SELECT v FROM kv WHERE user = $me AND k = ?', [key]);
      return row ? JSON.parse(row.v) : null;
    },
    async set(key, value) {
      await db.exec('INSERT INTO kv (user, k, v) VALUES ($me, ?, ?) ON CONFLICT (user, k) DO UPDATE SET v = excluded.v', [key, JSON.stringify(value)]);
    },
    async delete(key) {
      await db.exec('DELETE FROM kv WHERE user = $me AND k = ?', [key]);
    },
  };
}
