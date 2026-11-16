// 로컬 검증용 wrangler 설정(.wrangler/identity-test.jsonc)을 만든다: 원격 인증이 필요한 AI 바인딩만 뺀 사본.
//   node scripts/test/identity-dev-config.mjs && npx wrangler dev -c .wrangler/identity-test.jsonc --persist-to .wrangler/state-identity --port 8793 --var LEGACY_SUPABASE_URL:http://127.0.0.1:8792 --var LEGACY_SUPABASE_ANON_KEY:anon
import fs from 'node:fs';

const strip = (text) => text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
const cfg = JSON.parse(strip(fs.readFileSync('wrangler.jsonc', 'utf8')));
delete cfg.ai;
delete cfg.routes;
cfg.main = '../worker.js';
cfg.assets = { ...cfg.assets, directory: '..' };
for (const db of cfg.d1_databases ?? []) db.migrations_dir = '../d1/migrations';
fs.mkdirSync('.wrangler', { recursive: true });
fs.writeFileSync('.wrangler/identity-test.jsonc', JSON.stringify(cfg, null, 2));
