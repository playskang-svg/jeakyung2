#!/usr/bin/env node
// identity 검증 일괄 실행: 전용 로컬 DB(.wrangler/state-identity) 초기화 → 0001/0010 적용 → 샘플 이관 → wrangler dev → e2e → 종료.
// 다른 도메인의 마이그레이션·로컬 DB 는 건드리지 않는다.   실행(저장소 루트):  node scripts/test/identity-run.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';

const STATE = '.wrangler/state-identity';
const sh = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 실패`);
};
const d1 = (file) => sh('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--persist-to', STATE, '--file', file]);

fs.rmSync(STATE, { recursive: true, force: true });
d1('d1/migrations/0001_core.sql');
d1('d1/migrations/0010_identity.sql');
sh('node', ['scripts/migrate/identity.mjs', '--from-dir', 'scripts/migrate/sample/identity', '--out', '.wrangler/migrate-out-identity']);
d1('.wrangler/migrate-out-identity/identity.sql');
sh('node', ['scripts/test/identity-dev-config.mjs']);

const dev = spawn('npx', ['wrangler', 'dev', '-c', '.wrangler/identity-test.jsonc', '--persist-to', STATE, '--port', '8793',
  '--var', 'LEGACY_SUPABASE_URL:http://127.0.0.1:8792', '--var', 'LEGACY_SUPABASE_ANON_KEY:anon'], { shell: true, stdio: 'ignore' });
const stop = () => spawnSync('taskkill', ['/pid', String(dev.pid), '/T', '/F'], { stdio: 'ignore' });

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch('http://127.0.0.1:8793/api/gw/rpc/get_signup_options', { method: 'POST', body: '{}' })).ok) break; } catch { /* 아직 기동 중 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  sh('node', ['scripts/test/identity-e2e.mjs']);
  sh('node', ['scripts/test/identity-client.mjs']);
} finally {
  stop();
}
