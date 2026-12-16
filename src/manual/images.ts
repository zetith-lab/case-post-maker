/**
 * ③ で足した小さい画像・ロゴの置き場。画像は IndexedDB に入れ、この端末から外には出さない。
 * レイヤーの src にはキー（"mimg:…"）だけを入れる。
 *
 * 書き出す側も、`manualCtx(ctx)` で包んだ RenderCtx を使えば画像とロゴが描ける。
 * 先に `await prepareImages(doc)` を呼ぶと、読み込みが終わってから描ける。
 */
import type { Doc, RenderCtx } from '../doc/types';
import { loadLogo } from '../finish';

const DB = 'aligne-manual';
const STORE = 'images';
const PRE = 'mimg:';
const MAX = 2400;
const mem = new Map<string, HTMLImageElement>();
const busy = new Map<string, Promise<void>>();
const logos = new Map<string, HTMLImageElement>();
const waiting = new Set<() => void>();

/** 画像やロゴがあとから読み終わったときに呼ぶ */
export function onImageReady(f: () => void): () => void {
  waiting.add(f);
  return () => waiting.delete(f);
}
const ready = () => waiting.forEach((f) => f());

function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((res, rej) => {
      const t = d.transaction(STORE, mode);
      const r = f(t.objectStore(STORE));
      t.oncomplete = () => res(r.result);
      t.onerror = t.onabort = () => rej(t.error);
    });
  } finally {
    d.close();
  }
}
const toImage = (url: string) =>
  new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('画像を読めませんでした'));
    i.src = url;
  });

/** 端末の画像を足す。大きすぎるものは長辺 2400px に縮める（透明はそのまま残す） */
export async function addImage(file: Blob): Promise<{ src: string; w: number; h: number; saved: boolean }> {
  const url = URL.createObjectURL(file);
  let img: HTMLImageElement;
  try {
    img = await toImage(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const data = c.toDataURL(file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.95);
  const src = PRE + Math.random().toString(36).slice(2) + Date.now().toString(36);
  mem.set(src, await toImage(data));
  let saved = true;
  try {
    await idb('readwrite', (s) => s.put(data, src));
  } catch {
    saved = false; // 保存できなくても、開いている間は使える
  }
  return { src, w: c.width, h: c.height, saved };
}

function load(src: string): Promise<void> {
  let p = busy.get(src);
  if (!p) {
    p = idb<string | undefined>('readonly', (s) => s.get(src))
      .then(async (d) => {
        if (d) mem.set(src, await toImage(d));
        ready();
      })
      .catch(() => {});
    busy.set(src, p);
  }
  return p;
}
function loadLogoOnce(id: string): Promise<void> {
  const k = 'logo:' + id;
  let p = busy.get(k);
  if (!p) {
    p = loadLogo(import.meta.env.BASE_URL, id).then((i) => {
      if (i) logos.set(id, i);
      ready();
    });
    busy.set(k, p);
  }
  return p;
}

/** 元の ctx に無い画像・ロゴを、この端末の置き場から補う */
export function manualCtx(ctx: RenderCtx): RenderCtx {
  return {
    photo: (id) => ctx.photo(id),
    image: (src) => {
      const i = ctx.image(src) ?? mem.get(src);
      if (!i && src.startsWith(PRE)) void load(src);
      return i;
    },
    logo: (id) => {
      const i = ctx.logo(id) ?? logos.get(id);
      if (!i) void loadLogoOnce(id);
      return i;
    },
  };
}
export async function prepareImages(doc: Doc): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const p of doc.pages) {
    if (p.bgImage?.src.startsWith(PRE) && !mem.has(p.bgImage.src)) jobs.push(load(p.bgImage.src));
    for (const l of p.layers) {
      if (l.kind === 'image' && l.src.startsWith(PRE) && !mem.has(l.src)) jobs.push(load(l.src));
      if (l.kind === 'logo' && !logos.has(l.logoId)) jobs.push(loadLogoOnce(l.logoId));
    }
  }
  await Promise.all(jobs);
}
