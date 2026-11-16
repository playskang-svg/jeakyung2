// 테스트 전용: node:sqlite 위에 D1(env.DB)·R2(env.FILES) 모양만 흉내 낸다. 실제 마이그레이션 SQL 을 그대로 돌린다.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r })) }; }
  async first() { const r = this.db.prepare(this.sql).get(...this.args); return r ? { ...r } : null; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; }
}

export function createEnv(migrationFiles) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const file of migrationFiles) sqlite.exec(readFileSync(file, 'utf8'));
  const objects = new Map();
  const DB = {
    prepare: (sql) => new Stmt(sqlite, sql),
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try { const out = []; for (const s of stmts) out.push(await s.run()); sqlite.exec('COMMIT'); return out; } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
  const FILES = {
    objects,
    async put(key, value) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer());
      objects.set(key, { bytes, uploaded: new Date() });
    },
    async get(key) { const o = objects.get(key); return o ? { size: o.bytes.length, body: o.bytes, arrayBuffer: async () => o.bytes.slice().buffer } : null; },
    async delete(keys) { for (const k of [].concat(keys)) objects.delete(k); },
    async list() { return { objects: [...objects].map(([key, o]) => ({ key, size: o.bytes.length, uploaded: o.uploaded })), truncated: false }; },
  };
  return { DB, FILES, sqlite };
}
