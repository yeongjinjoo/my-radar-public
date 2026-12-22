// SQLite (built into Node) on one file. Requests are stored as JSON so the request shape can grow without migrations.
// ponytail: single-writer SQLite on a volume; move to Postgres when more than one server instance is needed.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { itemSnapshot, itemChanges } from '../dist/engine.mjs';
const hash = token => crypto.createHash('sha256').update(token).digest('hex');
export function openStore(dir = process.env.DATA_DIR || 'data') {
  if (dir !== ':memory:') mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dir === ':memory:' ? ':memory:' : path.join(dir, 'radar.db'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, settings TEXT NOT NULL DEFAULT '{}', email TEXT, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, data TEXT NOT NULL, next_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS requests_user ON requests(user_id);
    CREATE INDEX IF NOT EXISTS requests_due ON requests(next_at);
    CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, user_id TEXT NOT NULL, slot INTEGER NOT NULL, status TEXT NOT NULL, items TEXT NOT NULL DEFAULT '[]', errors TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, UNIQUE(request_id, slot));
    CREATE INDEX IF NOT EXISTS deliveries_user ON deliveries(user_id, created_at);
    CREATE TABLE IF NOT EXISTS seen(request_id TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(request_id, key));
    CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS feedback(request_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(request_id, key));
    CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('seen') WHERE name='snap'").get()) db.exec('ALTER TABLE seen ADD COLUMN snap TEXT');
  const request = row => row && { ...JSON.parse(row.data), id: row.id, userId: row.user_id, nextAt: row.next_at };
  const delivery = row => row && { id: row.id, requestId: row.request_id, slot: row.slot, manual: row.slot < 0, status: row.status, items: JSON.parse(row.items), errors: JSON.parse(row.errors), createdAt: row.created_at };
  const user = row => row && { id: row.id, settings: JSON.parse(row.settings) };
  return {
    get: key => db.prepare('SELECT value FROM kv WHERE key=?').get(key)?.value,
    set: (key, value) => db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value),
    userByToken(token) {
      const row = token && db.prepare('SELECT * FROM users WHERE token_hash=?').get(hash(token));
      if (row) db.prepare('UPDATE users SET seen_at=? WHERE id=?').run(Date.now(), row.id);
      return user(row);
    },
    user: id => user(db.prepare('SELECT * FROM users WHERE id=?').get(id)),
    createUser() {
      const token = crypto.randomBytes(32).toString('base64url'), id = crypto.randomUUID(), now = Date.now();
      db.prepare('INSERT INTO users(id,token_hash,created_at,seen_at) VALUES(?,?,?,?)').run(id, hash(token), now, now);
      return { user: { id, settings: {} }, token };
    },
    saveSettings: (id, settings) => db.prepare('UPDATE users SET settings=? WHERE id=?').run(JSON.stringify(settings), id),
    listRequests: userId => db.prepare('SELECT * FROM requests WHERE user_id=? ORDER BY created_at').all(userId).map(request),
    getRequest: (id, userId) => request(db.prepare('SELECT * FROM requests WHERE id=? AND user_id=?').get(id, userId)),
    saveRequest(userId, { id, userId: _, nextAt: __, ...data }, nextAt) {
      const now = Date.now();
      db.prepare(`INSERT INTO requests(id,user_id,data,next_at,created_at,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data, next_at=excluded.next_at, updated_at=excluded.updated_at WHERE user_id=excluded.user_id`).run(id, userId, JSON.stringify(data), nextAt, now, now);
    },
    deleteRequest(id, userId) {
      if (!db.prepare('DELETE FROM requests WHERE id=? AND user_id=?').run(id, userId).changes) return;
      db.prepare('DELETE FROM deliveries WHERE request_id=?').run(id);
      db.prepare('DELETE FROM seen WHERE request_id=?').run(id);
      db.prepare('DELETE FROM feedback WHERE request_id=?').run(id);
    },
    // One rating per (request, item). A null value takes the rating back.
    saveFeedback: (requestId, key, value, source = '') => value
      ? db.prepare('INSERT INTO feedback(request_id,key,value,source,at) VALUES(?,?,?,?,?) ON CONFLICT(request_id,key) DO UPDATE SET value=excluded.value, source=excluded.source, at=excluded.at').run(requestId, key, value, source, Date.now())
      : db.prepare('DELETE FROM feedback WHERE request_id=? AND key=?').run(requestId, key),
    // ponytail: a source counts as less useful at two "down" ratings that outnumber the "up" ones; weigh by recency or topic when this misfires.
    lowSources: requestId => db.prepare("SELECT source FROM feedback WHERE request_id=? AND source!='' GROUP BY source HAVING SUM(value='down')>=2 AND SUM(value='down')>SUM(value='up')").all(requestId).map(r => r.source),
    due: now => db.prepare('SELECT * FROM requests WHERE next_at IS NOT NULL AND next_at<=? ORDER BY next_at LIMIT 200').all(now).map(request),
    setNext: (id, nextAt) => db.prepare('UPDATE requests SET next_at=? WHERE id=?').run(nextAt, id),
    // The UNIQUE(request_id, slot) row is the lock: a slot is delivered at most once, even across restarts.
    claim: (requestId, userId, slot) => db.prepare("INSERT OR IGNORE INTO deliveries(request_id,user_id,slot,status,created_at) VALUES(?,?,?,'running',?)").run(requestId, userId, slot, Date.now()).changes === 1,
    finish: (requestId, slot, status, items, errors) => db.prepare('UPDATE deliveries SET status=?, items=?, errors=? WHERE request_id=? AND slot=?').run(status, JSON.stringify(items), JSON.stringify(errors), requestId, slot),
    delivery: (requestId, slot) => delivery(db.prepare('SELECT * FROM deliveries WHERE request_id=? AND slot=?').get(requestId, slot)),
    deliveries: (userId, limit = 60) => db.prepare('SELECT * FROM deliveries WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(userId, limit).map(delivery),
    latestWithItems: userId => delivery(db.prepare("SELECT * FROM deliveries WHERE user_id=? AND status='done' AND items!='[]' ORDER BY created_at DESC LIMIT 1").get(userId)),
    editedAt: requestId => db.prepare('SELECT updated_at at FROM requests WHERE id=?').get(requestId)?.at,
    lastManualAt: requestId => db.prepare('SELECT MAX(created_at) at FROM deliveries WHERE request_id=? AND slot<0').get(requestId)?.at,
    // Items this request has never delivered, plus delivered ones whose title or fields changed (with item.changes).
    // The stored snapshot keeps values a source later omits, so a field that drops out and comes back is not a change.
    // Rows from before change tracking have no snapshot: the first sighting only records one.
    fresh(requestId, items) {
      const get = db.prepare('SELECT snap FROM seen WHERE request_id=? AND key=?'), now = Date.now();
      const insert = db.prepare('INSERT INTO seen(request_id,key,at,snap) VALUES(?,?,?,?)'), update = db.prepare('UPDATE seen SET snap=? WHERE request_id=? AND key=?');
      db.exec('BEGIN');
      try {
        const out = [];
        for (const item of items) {
          const row = get.get(requestId, item.key);
          if (!row) { insert.run(requestId, item.key, now, JSON.stringify(itemSnapshot(item))); out.push(item); continue; }
          const before = row.snap ? JSON.parse(row.snap) : null, snap = JSON.stringify({ ...before, ...itemSnapshot(item) });
          if (snap === row.snap) continue;
          update.run(snap, requestId, item.key);
          const changes = before ? itemChanges(before, item) : [];
          if (changes.length) out.push({ ...item, changes });
        }
        db.exec('COMMIT'); return out;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    // Per request since a time: finished deliveries, failed ones, items delivered, and how the owner rated them.
    stats(userId, since) {
      const runs = db.prepare("SELECT request_id id, COUNT(*) runs, SUM(status='failed') failed, SUM(json_array_length(items)) items FROM deliveries WHERE user_id=? AND created_at>=? AND status!='running' GROUP BY request_id").all(userId, since);
      const votes = db.prepare("SELECT f.request_id id, SUM(f.value='up') up, SUM(f.value='down') down FROM feedback f JOIN requests r ON r.id=f.request_id WHERE r.user_id=? AND f.at>=? GROUP BY f.request_id").all(userId, since);
      return runs.map(r => ({ ...r, up: 0, down: 0, ...votes.find(v => v.id === r.id) }));
    },
    saveSub: (userId, sub) => db.prepare('INSERT INTO push_subs(endpoint,user_id,data,created_at) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, data=excluded.data').run(sub.endpoint, userId, JSON.stringify(sub), Date.now()),
    subs: userId => db.prepare('SELECT endpoint FROM push_subs WHERE user_id=?').all(userId).map(r => r.endpoint),
    deleteSub: endpoint => db.prepare('DELETE FROM push_subs WHERE endpoint=?').run(endpoint),
    close: () => db.close()
  };
}
