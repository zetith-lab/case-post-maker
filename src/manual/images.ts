/**
 * ③ で足した画像・ロゴの置き場。画像は開いている間だけメモリに置き、この端末から外には出さない。
 * 患者の写真が端末に残らないように、IndexedDB に入れるのはマイテンプレートに保存したときの、使っている画像だけ。
 * レイヤーの src にはキー（"mimg:…"）だけを入れる。
 *
 * 書き出す側も、`manualCtx(ctx)` で包んだ RenderCtx を使えば画像とロゴが描ける。
 * 先に `await prepareImages(doc)` を呼ぶと、読み込みが終わってから描ける。
 */
import type { Doc, RenderCtx } from '../doc/types';
import { loadLogo } from '../finish';
import { idb } from './image-store';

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

const toImage = (url: string) =>
  new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('画像を読めませんでした'));
    i.src = url;
  });

/** 端末の画像を足す。大きすぎるものは長辺 2400px に縮める（透明はそのまま残す） */
export async function addImage(file: Blob): Promise<{ src: string; w: number; h: number }> {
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
  temp.add(src);
  return { src, w: c.width, h: c.height };
}
/** 作品で使っている、足した画像 */
export const addedIn = (doc: Doc): string[] => [
  ...new Set(doc.pages.flatMap((p) => [p.bgImage?.src ?? '', ...p.layers.map((l) => (l.kind === 'image' ? l.src : ''))]).filter((s) => s.startsWith(PRE))),
];
/** マイテンプレートに保存する前に、使っている画像をこの端末に入れる */
export async function keepImages(doc: Doc): Promise<void> {
  for (const src of addedIn(doc)) {
    const i = mem.get(src);
    if (i) await idb('readwrite', (s) => s.put(i.src, src));
  }
}
/** 端末に残さない画像（「画像」から足したもの。患者の写真かもしれない） */
const temp = new Set<string>();
export const tempIn = (doc: Doc): string[] => addedIn(doc).filter((s) => temp.has(s));
/** 足した画像を端末に残す（宣材など、患者の写真ではないと分かっているもの） */
export async function keepImage(src: string): Promise<void> {
  const i = mem.get(src);
  if (!i) return;
  await idb('readwrite', (s) => s.put(i.src, src));
  temp.delete(src);
}
/** 作品で使っている画像の中身（編集データに入れる） */
export async function imagesOf(doc: Doc): Promise<Record<string, string>> {
  await prepareImages(doc);
  return Object.fromEntries(addedIn(doc).flatMap((s) => (mem.has(s) ? [[s, mem.get(s)!.src]] : [])));
}
/** 編集データに入っていた画像を、開いている間だけ使えるようにする */
export async function useImages(images: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(images)) {
    mem.set(k, await toImage(v));
    if (!/^mimg:(post|senzai)-/.test(k)) temp.add(k);
  }
  ready();
}
/** 前の作品で足した画像をメモリから手放す（テンプレートの画像は、使うときに読み直す） */
export function forgetImages(): void {
  mem.clear();
  temp.clear();
  for (const k of [...busy.keys()]) if (k.startsWith(PRE)) busy.delete(k);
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
