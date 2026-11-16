// *.r2.cmds.txt 의 `wrangler r2 object put` 줄을 병렬로 실행한다. put 은 덮어쓰기라 여러 번 돌려도 같다(멱등).
// 사용: node scripts/migrate/upload-r2.mjs [동시수=6]   (wrangler 가 대상 계정으로 로그인돼 있어야 한다)
import { readFileSync, readdirSync } from 'node:fs';
import { exec } from 'node:child_process';

const dir = '.wrangler/migrate-out';
const lines = readdirSync(dir).filter((f) => f.endsWith('.r2.cmds.txt'))
  .flatMap((f) => readFileSync(`${dir}/${f}`, 'utf8').split(/\r?\n/).filter((l) => l.trim()));
const limit = Number(process.argv[2]) || 6;
let next = 0, done = 0;
const failed = [];

const one = (cmd) => new Promise((resolve) => exec(cmd, { maxBuffer: 1 << 24 }, (err, _o, stderr) => {
  if (err) failed.push({ cmd, error: String(stderr || err.message).slice(-300) });
  resolve();
}));

async function worker() {
  while (next < lines.length) {
    const cmd = lines[next++];
    await one(cmd);
    if (++done % 25 === 0 || done === lines.length) console.log(`${done}/${lines.length} (실패 ${failed.length})`);
  }
}
await Promise.all(Array.from({ length: limit }, worker));
console.log(failed.length ? `실패 ${failed.length}건:` : '전부 업로드 완료.');
for (const f of failed) console.log(f.cmd.split(' ')[5], '-', f.error.replace(/\s+/g, ' '));
process.exitCode = failed.length ? 1 : 0;
