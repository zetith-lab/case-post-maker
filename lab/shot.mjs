/**
 * 見本の画面を png に撮る（この Mac の Chrome だけを使い、外への通信は止める）。
 *   node lab/shot.mjs real=fk fit … 撮らずに、写真欄の中の顔の位置だけを数字で出す
 *   node lab/shot.mjs [real=fk] [画面...]   … 先に npx vite --config lab/vite.config.ts --port 5176
 * 描いた顔は docs/spec/画面案/描いた顔/、実写真は docs/spec/画面案/実写真/<組>/ に入る（どちらも git に入らない）
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NAMES = {
  top: '01_TOP_アシスタント', 'top-first': '02_TOP_アシスタント_初回', 'top-moriya': '03_TOP_症例投稿', 'top-manual': '04_TOP_手動', patient: '05_撮影回', types: '06_型を選ぶ', photos: '07_写真',
  'photos-swap': '08_写真_入れ替え', adjust: '09_調整', export: '10_書き出し', 'export-done': '11_書き出し後', 'edit-type': '12_型を作る', manage: '13_型の並べ替え',
};
const args = process.argv.slice(2);
const set = args.find((a) => a.startsWith('real='))?.slice(5) ?? '';
const views = args.filter((a) => NAMES[a]);
const out = join('docs/spec/画面案', set ? `実写真/${set}` : '描いた顔');
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = mkdtempSync(join(tmpdir(), 'lab-shot-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--hide-scrollbars', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--no-first-run', '--disable-background-networking',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost', 'about:blank',
], { stdio: 'ignore' });
try {
  let tab;
  for (let i = 0; i < 50 && !tab; i++) {
    await wait(200);
    tab = (await fetch('http://localhost:9333/json').then((r) => r.json()).catch(() => [])).find((t) => t.type === 'page');
  }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const jobs = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    jobs.get(m.id)?.(m.result ?? m);
    if (m.method === 'Runtime.exceptionThrown') console.error(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const cdp = (method, params = {}) => new Promise((r) => (jobs.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const js = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
  const size = (width, height) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await cdp('Runtime.enable');
  await size(1280, 800);
  const origin = `http://localhost:${process.env.PORT ?? 5176}/lab/assistant.html`;
  await cdp('Page.navigate', { url: `${origin}${set ? `?real=${set}` : ''}#top` });
  for (let i = 0; i < 900 && !(await js('!!window.labInfo')); i++) await wait(400);
  console.log(JSON.stringify(await js('labInfo()')));
  if (args.includes('fit')) {
    for (const [t, l] of await js('labFit()')) console.log(t, l.map((f) => JSON.stringify(Object.values(f))).join(' '));
  } else for (const [name, w, h] of [['Mac', 1280, 800], ['iPad', 1024, 768]]) {
    await size(w, h);
    for (const v of views.length ? views : Object.keys(NAMES)) {
      await js(`location.hash = '${v}'`);
      await wait(v === 'adjust' ? 1500 : 500);
      const save = async (file) => writeFileSync(join(out, file), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
      await save(`${NAMES[v]}_${name}.png`);
      const over = await js(`[...document.querySelectorAll('#a *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible' && getComputedStyle(e).display !== 'inline').map((e) => e.className || e.tagName).slice(0, 5).join()`);
      if (over) console.log('はみ出し', name, v, over);
      const full = await js('document.documentElement.scrollHeight');
      if (v === 'types' && full > h + 40) {
        await size(w, full);
        await wait(200);
        await save(`${NAMES[v]}_全体_${name}.png`);
        await size(w, h);
      }
    }
  }
  ws.close();
} finally {
  chrome.kill();
  await wait(500);
  rmSync(profile, { recursive: true, force: true });
}
