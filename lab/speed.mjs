/**
 * 読み込み・書き出しにかかる秒数を測る（にせの Dropbox・描いた顔。外への通信は止める）。
 *   npx vite --config lab/vite.config.ts --port 5194 --strictPort   … 先に動かしておく
 *   PORT=5194 node lab/speed.mjs a          … ② の秒数（b は ①、c は ③。変更前の版でも動く。ほかと同時に動かさない）
 *   PORT=5194 node lab/speed.mjs free       … 手放す・入れ替え（fail は失敗、read は 429・一部失敗・途中でやめる、manual は ③、moriya は ①。並べて動かしてよい）
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = process.env.PORT ?? 5194, part = process.argv[2] ?? 'a';
const dbg = 9400 + (port % 100) * 10 + ['a', 'b', 'free', 'fail', 'read', 'c', 'manual', 'moriya'].indexOf(part);
const profile = mkdtempSync(join(tmpdir(), 'lab-speed-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-background-networking',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost', 'about:blank',
], { stdio: 'ignore' });

/** ページの中で動かす */
async function page(part) {
  const F = await import('/lab/fake-dropbox.ts');
  await F.install();
  const St = await import('/src/assistant/state.ts'), D = await import('/src/dropbox.ts');
  const Ph = await import('/src/assistant/photos.ts'), Ex = await import('/src/assistant/export.ts');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 30000) => {
    for (const t = performance.now(); ; await sleep(10)) {
      const v = f();
      if (v) return v;
      if (performance.now() - t > ms) throw new Error(`時間切れ ${f} ${St.host.screen()} ${document.body.innerText.slice(0, 300)} ${JSON.stringify(window.__out ?? {})}`);
    }
  };
  const $ = (q) => document.querySelector(q);
  const byText = (t) => [...document.querySelectorAll('button')].reverse().find((b) => b.innerText.includes(t) && !b.disabled);
  const timed = async (f) => {
    const t = performance.now();
    await f();
    return Math.round(performance.now() - t) / 1000;
  };
  await until(() => St.host.models() === 'ready');
  // 1 回 27 枚にする
  for (const k of [...F.files.keys()]) {
    const b = await F.files.get(k)();
    for (const n of ['', '_2', '_3']) F.files.set(k.replace('.JPG', `${n}.JPG`), async () => b);
  }
  Object.assign(F.opt, { wait: 150, thumb: 150, full: 1500 });
  const P = (await D.suggestPatients('99001'))[0], ss = await D.sessions(P);
  const sel = [ss.find(D.isBefore), ss.at(-1)];
  const out = { 条件: { ...F.opt, 枚数: sel.map((s) => s.files.length) } };
  window.__out = out;
  const load2 = () => St.loadSessions(P, sel, () => {});
  const names = () => St.S.rounds.map((r) => r.shots.map((s) => s.name).join()).join('/');
  const fresh = () => (F.got.length = 0);
  const dup = () => F.got.filter((g) => !g.aborted).length - new Set(F.got.filter((g) => !g.aborted).map((g) => g.path)).size;
  const go = async (dwell) => {
    St.start(St.store.list().at(-1));
    fresh();
    Ph.openPhotos();
    await sleep(dwell);
  };
  const run2 = async () => {
    Ex.openExport();
    (await until(() => $('[data-run]:not([disabled])'))).click();
    const no = await until(() => byText('保存しない'), 5000);
    return timed(async () => (no.click(), await until(() => /ダウンロードしました|書き出せませんでした/.test(document.body.innerText))));
  };
  if ('abc'.includes(part)) await load2(); // 1 回目は解析の準備が入るので捨てる
  // ②
  if (part === 'a') {
  out['②読み込み'] = await timed(load2);
  out.順番 = names() === sel.map((s) => s.files.map((e) => e.name).join()).join('/');
  await go(0);
  out['②書き出し_すぐ押す'] = await run2();
  out['②使う写真'] = new Set(F.got.map((g) => g.path).filter((p) => !p.includes('_Aligne'))).size;
  out['②二重'] = dup();
  out.型 = [St.S.type.name, St.store.list().length, [...new Set(F.got.map((g) => g.path.split('/').slice(-2).join('/')))].join()];
  await load2();
  await go(10000);
  out['②書き出し_10秒調整してから'] = await run2();
  out['②二重_10秒'] = dup();
  return out;
  }
  // ③：② で組んだ作品を開いて、書き出す。押してから「Dropbox にも保存しますか？」が出る（画像ができた）まで
  const Br = await import('/src/assistant/manual-bridge.ts');
  const open3 = async (dwell) => {
    St.start(St.store.list().at(-1));
    fresh();
    await Br.startManual({ from: 'doc', doc: St.S.doc }, () => St.host.go.top());
    await until(() => $('.mn [data-do="export"]'));
    await sleep(dwell);
  };
  const run3 = () => timed(async () => ($('.mn [data-do="export"]').click(), await until(() => $('[data-no]'))));
  if (part === 'c') {
    await open3(0);
    out['③書き出し_すぐ押す'] = await run3();
    out['③使う写真'] = new Set(F.got.map((g) => g.path).filter((p) => !p.includes('_Aligne'))).size;
    out['③二重'] = dup();
    $('[data-no]').click();
    await sleep(1500);
    await load2();
    await open3(10000);
    out['③書き出し_10秒調整してから'] = await run3();
    out['③二重_10秒'] = dup();
    return out;
  }
  // ①
  const load1 = async () => {
    St.host.go.moriya(P);
    const b = await until(() => $('#load'));
    return timed(async () => (b.click(), await until(() => St.host.screen() === 'make')));
  };
  const toFinish = async (dwell) => {
    byText('投稿の比較ペア').click();
    for (let i = 0; i < 5 && St.host.screen() !== 'finish'; i++) {
      const was = St.host.screen();
      (await until(() => $('#next:not([disabled])'))).click();
      await until(() => St.host.screen() !== was);
    }
    await sleep(dwell);
  };
  const run1 = () => timed(async () => (await until(() => $('#next'))).click() ?? (await until(() => St.host.screen() === 'export')));
  if (part === 'b') {
  out['①読み込み'] = await load1();
  fresh();
  await toFinish(0);
  out['①書き出し_すぐ押す'] = await run1();
  out['①使う写真'] = new Set(F.got.map((g) => g.path).filter((p) => !p.includes('_Aligne'))).size;
  out['①二重'] = dup();
  await load1();
  fresh();
  await toFinish(10000);
  out['①書き出し_10秒調整してから'] = await run1();
  out['①二重_10秒'] = dup();
  return out;
  }

  const Pf = await import('/src/prefetch.ts');
  const c = (out.確かめ = {});
  if (part === 'free') {
  await load2();
  await go(0);
  await run2();
  c.型 = [St.S.type.name, St.store.list().map((t) => t.name).join()];
  c.書き出しで取ったもの = [...new Set(F.got.map((g) => g.path.split('/').slice(-2).join('/')))];
  c.書き出し後に持っている = Pf.held();
  St.host.go.top();
  c.TOPに戻ると手放す = Pf.held();
  // 取っている途中に TOP へ
  await load2();
  await go(700);
  c.途中 = Pf.held();
  St.host.go.top();
  await sleep(50);
  c.途中でTOPへ = { ...Pf.held(), 中止: F.got.filter((g) => g.aborted).length, 取り切った: F.got.filter((g) => !g.aborted).length };
  // 患者を変えた（読み直した）
  await load2();
  await go(6000);
  c.変える前 = Pf.held();
  St.reset({ ...P, path: P.path + 'x' }, []);
  c.患者を変えた = Pf.held();
  // 入れ替え
  await load2();
  await go(6000);
  const l = St.allPhotos(St.S.doc)[0], other = St.befores().find((s) => !St.allPhotos(St.S.doc).some((x) => x.shotId === s.id));
  const M = await import('/src/doc/model.ts');
  const h0 = Pf.held().files, n0 = F.got.length;
  St.commit(M.updateLayers(St.S.doc, l.id, { shotId: other.id }));
  Ph.openPhotos();
  await sleep(2500);
  c.入れ替え = { 前: h0, 後: Pf.held().files, 取った: F.got.length - n0 };
  }
  if (part === 'manual') {
    await load2();
    await open3(6000);
    c.開いて6秒 = Pf.held();
    const key = (key, o = {}) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o }));
    const n = F.got.length;
    $('.mn-ll [data-id] [data-pick]').click();
    await sleep(100);
    key('Delete');
    await sleep(600);
    c.写真を1枚消す = { ...Pf.held(), 新しく取った: F.got.length - n };
    $('[data-do="undo"]').click();
    await sleep(3500);
    c.取り消すと取り直す = { ...Pf.held(), 新しく取った: F.got.length - n };
    const before = F.files.size;
    await run3();
    c.聞いた文 = $('[data-no]').closest('.box').innerText.split('\n')[0];
    $('[data-no]').click();
    await sleep(3000);
    c.保存しない = F.files.size - before;
    await run3();
    $('[data-yes]').click();
    await until(() => /保存しました/.test(document.body.innerText));
    await sleep(1500);
    c.保存する = [...F.files.keys()].slice(before);
    c.書き出し後 = Pf.held();
    $('.mn [data-do="exit"]').click();
    await until(() => St.host.screen() === 'top');
    await sleep(500);
    c.TOPへ = Pf.held();
  }
  if (part === 'moriya') {
    const st = () => window.__cp.state().rounds;
    await load1();
    c.順番 = st().map((r) => r.shots.map((s) => s.name).join()).join('/') === sel.map((s) => s.files.map((e) => e.name).join()).join('/');
    // ✕ で取り消す：撮影回の画面に残り、取るのも止まる
    St.host.go.moriya(P);
    (await until(() => $('#load'))).click();
    await until(() => / [3-9] \/ /.test($('#msg')?.textContent ?? ''));
    $('#xcancel').click();
    await sleep(3000);
    const n = F.calls.length;
    await sleep(2500);
    c.取り消し = { 画面: St.host.screen(), 覆い: !!$('.overlay'), そのあとの通信: F.calls.length - n };
    // 途中で 1 枚も読めなくなったら、知らせて撮影回の画面に残る
    let said = '';
    window.alert = (t) => (said = t);
    Object.assign(F.fail, { what: 'read', times: 999, after: 0 });
    $('#load').click();
    await until(() => said);
    F.fail.times = 0;
    c.読めないとき = [said, St.host.screen(), !!$('.overlay')];
    await load1();
    // 裏での取得が失敗しても書き出せる
    Object.assign(F.fail, { what: 'download', times: 999, after: 0 });
    fresh();
    await toFinish(3000);
    F.fail.times = 0;
    await run1();
    c.失敗のあとの書き出し = St.host.screen();
    c.持っている = Pf.held();
    St.host.go.moriya({ ...P });
    await (await until(() => $('#load'))).click();
    await sleep(100);
    c.読み直すと手放す = Pf.held();
  }
  if (part === 'fail') {
  // 裏での取得が全部失敗 → 書き出しで取り直す
  await load2();
  Object.assign(F.fail, { what: 'download', times: 999, after: 0 });
  await go(6000);
  c.失敗中 = Pf.held();
  F.fail.times = 0;
  await run2();
  c.失敗のあとの書き出し = /ダウンロードしました/.test(document.body.innerText);
  // 書き出しでも失敗 → 知らせて、もう一度押せば書き出せる
  await load2();
  Object.assign(F.fail, { what: 'download', times: 999, after: 0 });
  await go(0);
  await run2();
  c.書き出しも失敗 = { 知らせた: /書き出せませんでした/.test(document.body.innerText), full残り: St.S.rounds.flatMap((r) => r.shots).filter((s) => s.full).length };
  F.fail.times = 0;
  document.querySelectorAll('[role=status]').forEach((e) => e.remove());
  await run2();
  c.もう一度 = /ダウンロードしました/.test(document.body.innerText);
  }
  if (part === 'read') {
  // 429
  F.calls.length = 0;
  Object.assign(F.opt, { busy: 2, retry: 2 });
  c['429_読み込み'] = await timed(load2);
  c['429_送った時刻'] = F.calls.filter((x) => /thumb/.test(x.at)).slice(0, 5).map((x) => [Math.round(x.t - F.calls[0].t), x.status]);
  c['429_順番と枚数'] = names() === sel.map((s) => s.files.map((e) => e.name).join()).join('/') && !St.S.load;
  // 一部だけ失敗 → もう一度読む
  Object.assign(F.fail, { what: 'thumb', times: 0, after: 0 });
  const gone = sel[1].files[3].path, keep = F.files.get(gone);
  F.files.set(gone, async () => new Blob(['x'], { type: 'image/jpeg' }));
  await load2();
  c.一部失敗 = St.S.load?.failed.map((f) => f.entry.name);
  F.files.set(gone, keep);
  await St.retry(() => {});
  c.読み直し = [St.S.load, St.S.rounds.map((r) => r.shots.length)];
  // 途中でやめる
  const j = load2();
  await until(() => St.S.rounds[0]?.shots.length > 3);
  St.reset(null, []);
  c.途中でやめる = [await j, St.S.rounds.length];
  }
  return out;
}

try {
  let tab;
  for (let i = 0; i < 50 && !tab; i++) {
    await wait(200);
    tab = (await fetch(`http://localhost:${dbg}/json`).then((r) => r.json()).catch(() => [])).find((t) => t.type === 'page');
  }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const jobs = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    jobs.get(m.id)?.(m.result ?? m);
  };
  const cdp = (method, params = {}) => new Promise((r) => (jobs.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `http://localhost:${port}/` });
  await wait(3000);
  const r = await cdp('Runtime.evaluate', { expression: `(${page})(${JSON.stringify(part)})`, awaitPromise: true, returnByValue: true });
  console.log(r.exceptionDetails ? (r.exceptionDetails.exception?.description ?? r) : JSON.stringify(r.result.value, null, 1));
  ws.close();
} finally {
  chrome.kill();
  await wait(500);
  rmSync(profile, { recursive: true, force: true });
}
