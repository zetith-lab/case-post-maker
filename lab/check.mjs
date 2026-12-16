/** node lab/check.mjs <fk|ik> [式を書いたファイル...]: 比較ペアの数字（式があればその結果）を出す。先に lab の開発サーバーを動かしておく。絵は出さない */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = 9444 + (process.argv[2] === 'ik' ? 1 : 0);
const profile = mkdtempSync(join(tmpdir(), 'lab-check-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost', 'about:blank'], { stdio: 'ignore' });
try {
  let tab;
  for (let i = 0; i < 50 && !tab; i++) (await wait(200), (tab = (await fetch(`http://localhost:${port}/json`).then((r) => r.json()).catch(() => [])).find((t) => t.type === 'page')));
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const jobs = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); jobs.get(m.id)?.(m); };
  const js = (expression) => new Promise((r) => (jobs.set(++id, (m) => r(m.result?.exceptionDetails ? 'エラー ' + JSON.stringify(m.result.exceptionDetails.exception?.description) : m.result?.result?.value)), ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))));
  ws.send(JSON.stringify({ id: ++id, method: 'Page.navigate', params: { url: `http://localhost:${process.env.PORT ?? 5176}/lab/check.html?real=${process.argv[2]}` } }));
  for (let i = 0; i < 900 && !(await js('window.ready')); i++) await wait(400);
  if (process.argv.length < 4) console.log(await js('report()'));
  for (const f of process.argv.slice(3)) console.log(await js(readFileSync(f, 'utf8')));
  ws.close();
} finally {
  chrome.kill();
  await wait(400);
  rmSync(profile, { recursive: true, force: true });
}
