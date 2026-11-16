// 결재 테스트용 D1/R2 대역. node:sqlite(진짜 SQLite)에 D1 의 prepare/bind/first/all/run/batch 모양만 입힌다.
// batch 는 한 트랜잭션이고 구문 사이에 changes() 가 이어지므로, 서버의 batch 가드(changes()>0, EXISTS nonce)를 그대로 검증할 수 있다.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function createD1(migrationFiles = []) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of migrationFiles) db.exec(readFileSync(f, 'utf8'));
  const exec = (sql, args) => {
    const st = db.prepare(sql);
    for (const v of args) if (v === undefined) throw new Error('D1_TYPE_ERROR: undefined bind');
    if (st.columns().length > 0) {
      const results = st.all(...args);
      return { results, success: true, meta: { changes: 0, rows_read: results.length } };
    }
    const r = st.run(...args);
    return { results: [], success: true, meta: { changes: Number(r.changes) } };
  };
  const prepare = (sql) => {
    const make = (args) => ({
      sql, args,
      bind: (...a) => make(a),
      async all() { return exec(sql, args); },
      async run() { return exec(sql, args); },
      async first(col) { const row = exec(sql, args).results[0] ?? null; return row && col ? row[col] : row; },
      async raw() { return exec(sql, args).results.map((r) => Object.values(r)); },
    });
    return make([]);
  };
  return {
    prepare,
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => exec(s.sql, s.args)); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    raw: db,
  };
}

export function createR2() {
  const store = new Map();
  const toBytes = async (body) => {
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    return new Uint8Array(await new Response(body).arrayBuffer());
  };
  return {
    store,
    async put(key, body, opts) { const bytes = await toBytes(body); store.set(key, { bytes, opts }); return { key, size: bytes.length }; },
    async get(key) { const o = store.get(key); return o ? { body: new Response(o.bytes).body, size: o.bytes.length, httpMetadata: o.opts?.httpMetadata } : null; },
    async delete(key) { store.delete(key); },
  };
}
