/**
 * 守屋先生モードの宣材（先生の写真）。院の Dropbox のフォルダを一度選ぶと、中の画像が候補として並ぶ。
 * フォルダの場所と、いつも使う 1 枚の名前だけを _Aligne/宣材.json に置く（場所も写真も、公開しているこのアプリには入れない）。
 * 選んだ 1 枚と、大きな画像の見本は、この端末に縮めて置く。
 */
import * as dbx from '../dropbox';
import { icon } from '../icons';
import { idb, pruneImages, SENZAI_KEY } from '../manual/image-store';
import { toast } from '../ui/motion';
import { esc } from './parts';

const FILE = '宣材.json';
const IMG = /\.(jpe?g|png)$/i;
/** 影だけの画像（切り抜きグラデ）は候補に出さない */
const SKIP = /グラデ/;
/** Dropbox が縮小版を作れる大きさの上限 */
const BIG = 20 * 1000 * 1000;

interface Img { src: string; w: number; h: number }
interface Mine { folder: string; use: string; img: Img | null; big: Record<string, string> }
function mine(): Mine {
  const none: Mine = { folder: '', use: '', img: null, big: {} };
  try {
    return { ...none, ...JSON.parse(localStorage.getItem(SENZAI_KEY) ?? '{}') };
  } catch {
    return none;
  }
}
const keep = (m: Partial<Mine>) => localStorage.setItem(SENZAI_KEY, JSON.stringify({ ...mine(), ...m }));
/** 費用のページに入れる 1 枚（選んでいなければ null） */
export const senzai = (): Img | null => mine().img;

const newKey = () => `mimg:senzai-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
/** 縮める。PNG は、まわりの透明なところを切り落とす */
async function shrink(f: File, max: number): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(f);
  const i = new Image();
  try {
    await new Promise<void>((ok, ng) => ((i.onload = () => ok()), (i.onerror = () => ng(new Error('画像を読めませんでした'))), (i.src = url)));
    const k = Math.min(1, max / Math.max(i.naturalWidth, i.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(i.naturalWidth * k));
    c.height = Math.max(1, Math.round(i.naturalHeight * k));
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(i, 0, 0, c.width, c.height);
    if (f.type !== 'image/png') return c;
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let l = c.width, t = c.height, r = -1, b = -1;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++)
        if (d[(y * c.width + x) * 4 + 3] > 12) (l = Math.min(l, x)), (r = Math.max(r, x)), (t = Math.min(t, y)), (b = y);
    if (r < 0 || (r - l + 1 === c.width && b - t + 1 === c.height)) return c;
    const o = document.createElement('canvas');
    o.width = r - l + 1;
    o.height = b - t + 1;
    o.getContext('2d')!.drawImage(c, -l, -t);
    return o;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------- Dropbox との行き来 ---------- */
interface Item { name: string; path: string; size: number }
let cache: { folder: string; items: Item[] } | null = null;
/** 見本の絵（開いている間だけ） */
const thumbs = new Map<string, string>();
const idOf = (x: Item) => `${x.path}:${x.size}`;

const save = () => dbx.writeAligneJson(FILE, { folder: mine().folder, use: mine().use });
async function setUse(x: Item | null): Promise<void> {
  if (!x) keep({ use: '', img: null });
  else {
    const f = await dbx.download(x.path);
    const c = await shrink(f, 1600), src = newKey();
    await idb('readwrite', (s) => s.put(c.toDataURL(f.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.95), src));
    keep({ use: x.name, img: { src, w: c.width, h: c.height } });
  }
  void pruneImages();
}
let synced = false;
/** ほかの端末で決めたフォルダと 1 枚に合わせる。候補を返す（フォルダがまだなら null） */
async function load(): Promise<Item[] | null> {
  let want = mine().use;
  if (!synced) {
    const r = await dbx.readAligneJson<{ folder?: unknown; use?: unknown }>(FILE);
    if (typeof r?.folder === 'string' && r.folder) {
      want = typeof r.use === 'string' ? r.use : '';
      keep({ folder: r.folder });
    }
    synced = true;
  }
  const { folder } = mine();
  if (!folder) return null;
  if (cache?.folder !== folder) {
    const a = await dbx.listFolder(folder);
    cache = {
      folder,
      items: a.filter((e) => e.tag === 'file' && IMG.test(e.name) && !SKIP.test(e.name.normalize('NFC'))).map((e) => ({ name: e.name, path: e.path, size: e.size ?? 0 })).sort((p, q) => p.name.localeCompare(q.name, 'ja', { numeric: true })),
    };
  }
  const m = mine();
  // 1 枚を取れなくても、候補は出す（次に開いたときに取り直す）
  if (want !== m.use || (want && !m.img)) await setUse(cache.items.find((x) => x.name === want) ?? null).catch((e) => (console.error(e), (synced = false)));
  return cache.items;
}
/** 大きな画像の見本を作っているところ（画面を描き直しても、二重に取らない） */
const making = new Map<string, Promise<string>>();
async function bigThumb(x: Item): Promise<string> {
  const id = idOf(x), old = mine().big[id];
  const had = old && (await idb<string | undefined>('readonly', (s) => s.get(old)));
  if (had) return had;
  const f = await dbx.download(x.path), src = newKey();
  const url = (await shrink(f, 320)).toDataURL(f.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9);
  await idb('readwrite', (s) => s.put(url, src));
  keep({ big: { ...mine().big, [id]: src } });
  return url;
}
/** 見本をそろえる。小さいものは Dropbox の縮小版、大きいものは元の画像から 1 回だけ作って端末に置く */
async function fillThumbs(items: Item[], put: (x: Item) => void): Promise<void> {
  const need = items.filter((x) => !thumbs.has(idOf(x)));
  const small = need.filter((x) => x.size <= BIG);
  const slow = need.filter((x) => x.size > BIG);
  if (small.length) {
    const got = await dbx.thumbnails(small.map((x) => x.path), undefined, 'w256h256', 'png');
    small.forEach((x, i) => {
      const f = got[i];
      if (!f) return void slow.push(x);
      thumbs.set(idOf(x), URL.createObjectURL(f));
      put(x);
    });
  }
  for (const x of slow) {
    const id = idOf(x);
    let job = making.get(id);
    if (!job) making.set(id, (job = bigThumb(x).finally(() => making.delete(id))));
    thumbs.set(id, await job);
    put(x);
  }
}

/* ---------- 画面 ---------- */
const why = (e: unknown) => String((e as Error)?.message ?? e);
const card = (x: Item, on: boolean) =>
  `<button data-sz="${esc(x.name)}" aria-pressed="${on}" class="${on ? 'on' : ''}" aria-label="${esc(x.name)}"><i>${thumbs.has(idOf(x)) ? `<img src="${esc(thumbs.get(idOf(x))!)}" alt="">` : '<em>読み込み中</em>'}</i>${/\.jpe?g$/i.test(x.name) ? '<small>背景あり</small>' : ''}${on ? `<b>${icon('check', 14)}</b>` : ''}</button>`;
async function grid(box: HTMLElement, items: Item[], use: string, tap: (x: Item, b: HTMLButtonElement) => void) {
  box.innerHTML = `<div class="sz">${items.map((x) => card(x, x.name === use)).join('')}</div>`;
  const of = (x: Item) => [...box.querySelectorAll<HTMLButtonElement>('[data-sz]')].find((b) => b.dataset.sz === x.name);
  for (const x of items) of(x)!.onclick = (e) => tap(x, e.currentTarget as HTMLButtonElement);
  try {
    await fillThumbs(items, (x) => {
      const i = of(x)?.querySelector('i');
      if (i) i.innerHTML = `<img src="${esc(thumbs.get(idOf(x))!)}" alt="">`;
    });
  } catch (e) {
    console.error(e);
    box.querySelectorAll('.sz em').forEach((m) => (m.textContent = '見本なし'));
  }
}

/** TOP の「宣材」の欄 */
export async function senzaiBox(el: HTMLElement): Promise<void> {
  const say = (t: string, act = '') => (el.innerHTML = `<small>${esc(t)}</small>${act}`);
  if (!dbx.isLoggedIn()) return void say('Dropbox にログインすると、宣材を選べます');
  if (!cache) say('読み込み中です');
  let items: Item[] | null;
  try {
    items = await load();
  } catch (e) {
    console.error(e);
    if (!el.isConnected) return;
    say(`宣材を読めませんでした。${why(e)}`, `<div class="ch"><button data-again>もう一度</button><button data-pick>${icon('photos', 18)}フォルダを選び直す</button></div>`);
    el.querySelector<HTMLElement>('[data-again]')!.onclick = () => void senzaiBox(el);
    el.querySelector<HTMLElement>('[data-pick]')!.onclick = () => pickFolder(() => void senzaiBox(el));
    return;
  }
  if (!el.isConnected) return;
  const bind = () => (el.querySelector<HTMLElement>('[data-pick]')!.onclick = () => pickFolder(() => void senzaiBox(el)));
  if (!items) {
    say('Dropbox の宣材フォルダを 1 回だけ選びます。ほかの端末にも同じ設定が出ます', `<div class="ch"><button data-pick>${icon('photos', 18)}フォルダを選ぶ</button></div>`);
    return void bind();
  }
  el.innerHTML = `<div data-grid></div><div class="ch"><button data-pick>${icon('photos', 18)}フォルダを変える</button></div>`;
  bind();
  const box = el.querySelector<HTMLElement>('[data-grid]')!;
  if (!items.length) return void (box.innerHTML = '<small>このフォルダには、使える画像がありません</small>');
  await grid(box, items, mine().use, async (x, b) => {
    if (box.classList.contains('busy')) return;
    box.classList.add('busy');
    const off = mine().use === x.name, had = b.querySelector('i')!.innerHTML;
    if (!off) b.querySelector('i')!.innerHTML = '<em>準備中</em>';
    try {
      await setUse(off ? null : x);
      toast(off ? '宣材を外しました' : '費用のページの右上に入ります');
      await save().catch((e) => (console.error(e), toast(`この端末では使えます。ほかの端末には伝わっていません。${why(e)}`, { error: true, ms: 5000 })));
    } catch (e) {
      console.error(e);
      b.querySelector('i')!.innerHTML = had;
      toast(`宣材を入れられませんでした。${why(e)}`, { error: true, ms: 5000 });
    }
    box.classList.remove('busy');
    if (el.isConnected) void senzaiBox(el);
  });
}

function dialog(title: string): { box: HTMLElement; close(): void } {
  const el = document.createElement('div');
  el.className = 'as sv-dlg sz-dlg';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', title);
  el.innerHTML = `<div class="box"><h3>${title}</h3><div data-body></div><div class="acts"><button type="button" class="ln" data-x>やめる</button></div></div>`;
  const close = () => (el.remove(), removeEventListener('keydown', key, true));
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation(), close();
  };
  addEventListener('keydown', key, true);
  el.querySelector<HTMLElement>('[data-x]')!.onclick = close;
  document.body.append(el);
  el.querySelector<HTMLElement>('[data-x]')!.focus();
  return { box: el.querySelector<HTMLElement>('[data-body]')!, close };
}

/** 症例写真フォルダの隣から、フォルダをたどって選ぶ */
function pickFolder(done: () => void) {
  const { box, close } = dialog('宣材のフォルダを選ぶ');
  let seq = 0;
  const open = async (path: string, top: string) => {
    const my = ++seq;
    box.innerHTML = '<small>読み込み中です</small>';
    let a: dbx.Entry[];
    try {
      a = await dbx.listFolder(path);
    } catch (e) {
      console.error(e);
      if (my === seq) box.innerHTML = `<small>フォルダを読めませんでした。${esc(why(e))}</small>`;
      return;
    }
    if (my !== seq || !box.isConnected) return;
    const dirs = a.filter((e) => e.tag === 'folder').sort((p, q) => p.name.localeCompare(q.name, 'ja', { numeric: true }));
    const n = a.filter((e) => e.tag === 'file' && IMG.test(e.name) && !SKIP.test(e.name.normalize('NFC'))).length;
    box.innerHTML = `<p>${esc(path.slice(top.length).split('/').filter(Boolean).join(' › ') || 'Dropbox')}</p>
      ${n ? `<button class="go" data-use>このフォルダを使う（画像 ${n} 枚）</button>` : ''}
      <div class="sz-dirs">${path !== top ? `<button data-up>${icon('back', 16)}上のフォルダへ</button>` : ''}${dirs.map((d, i) => `<button data-d="${i}">${esc(d.name)}</button>`).join('')}</div>`;
    box.querySelectorAll<HTMLElement>('[data-d]').forEach((b) => (b.onclick = () => void open(dirs[Number(b.dataset.d)].path, top)));
    const up = box.querySelector<HTMLElement>('[data-up]');
    if (up) up.onclick = () => void open(path.slice(0, path.lastIndexOf('/')), top);
    const use = box.querySelector<HTMLButtonElement>('[data-use]');
    if (use)
      use.onclick = async () => {
        use.disabled = true;
        keep({ folder: path, use: '', img: null });
        cache = null;
        synced = true;
        await save().catch((e) => (console.error(e), toast(`この端末では使えます。ほかの端末には伝わっていません。${why(e)}`, { error: true, ms: 5000 })));
        close();
        done();
      };
  };
  void dbx.caseRoot().then((r) => {
    const top = r.slice(0, r.lastIndexOf('/'));
    return open(top, top);
  }).catch((e) => (box.innerHTML = `<small>${esc(why(e))}</small>`));
}

/** カスタムの「画像」から宣材を選ぶ。選んだ画像を use に渡す */
export function pickSenzai(use: (f: File) => Promise<void>) {
  const { box, close } = dialog('宣材を置く');
  box.innerHTML = '<small>読み込み中です</small>';
  if (!dbx.isLoggedIn()) return void (box.innerHTML = '<small>Dropbox にログインすると、宣材を選べます</small>');
  void load().then((items) => {
    if (!box.isConnected) return;
    if (!items?.length) return void (box.innerHTML = '<small>宣材のフォルダがまだです。TOP の AKI Studio の「宣材」で選んでください</small>');
    return grid(box, items, '', async (x, b) => {
      if (box.classList.contains('busy')) return;
      box.classList.add('busy');
      const i = b.querySelector('i')!, had = i.innerHTML;
      i.innerHTML = '<em>準備中</em>';
      try {
        const f = await dbx.download(x.path), png = f.type === 'image/png';
        const c = await shrink(f, 2000);
        const s = await new Promise<Blob | null>((r) => c.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.95));
        if (!s) throw new Error('画像を作れませんでした');
        if (!box.isConnected) return;
        close();
        await use(new File([s], x.name, { type: s.type }));
      } catch (e) {
        console.error(e);
        i.innerHTML = had;
        toast(`宣材を置けませんでした。${why(e)}`, { error: true, ms: 5000 });
      }
      box.classList.remove('busy');
    });
  }).catch((e) => (console.error(e), (box.innerHTML = `<small>宣材を読めませんでした。${esc(why(e))}</small>`)));
}
