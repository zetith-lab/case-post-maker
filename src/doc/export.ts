/** 作品の書き出し（ページごとに 1 ファイル）と ZIP。すべて端末の中で行う。 */
import { Zip, ZipPassThrough, zipSync } from 'fflate';
import { renderPage } from './render';
import type { Doc, Page, RenderCtx } from './types';

export type ExportType = 'image/png' | 'image/jpeg';
export interface ExportFile {
  name: string;
  blob: Blob;
}
export interface ExportOptions {
  /** 1 ページ終わるごとに呼ぶ（進み具合の表示用） */
  onPage?: (done: number, total: number) => void;
  /** 途中でやめる（AbortError を投げる） */
  signal?: AbortSignal;
  /** ファイル名（拡張子なし）。無ければ <作品名>_<ページ番号> */
  names?: (page: Page, index: number) => string;
}

/** ファイル名に使えない文字を除く */
export const safeName = (s: string) =>
  s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '') || '作品';

const toBlob = (c: HTMLCanvasElement, type: ExportType) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('画像を作れませんでした'))), type, type === 'image/jpeg' ? 0.92 : undefined));

/**
 * 入れたはずなのに読み込めていない写真・画像（書き出すと抜ける）。書き出す前に確かめる用。
 * 空のままの写真欄は含まない。
 */
export function missingSources(doc: Doc, ctx: RenderCtx): { photos: string[]; images: string[]; logos: string[] } {
  const photos = new Set<string>(), images = new Set<string>(), logos = new Set<string>();
  for (const p of doc.pages) {
    if (p.bgImage && !ctx.image(p.bgImage.src)) images.add(p.bgImage.src);
    for (const l of p.layers) {
      if (l.hidden) continue;
      if (l.kind === 'photo' && l.shotId && !ctx.photo(l.shotId)) photos.add(l.shotId);
      if (l.kind === 'image' && !ctx.image(l.src)) images.add(l.src);
      if (l.kind === 'logo' && !ctx.logo(l.logoId)) logos.add(l.logoId);
    }
  }
  return { photos: [...photos], images: [...images], logos: [...logos] };
}

/** 作品を画像にする。名前は <作品名>_<ページ番号>（10 ページ以上は 01 から） */
export async function exportDoc(doc: Doc, ctx: RenderCtx, type: ExportType, opt: ExportOptions = {}): Promise<ExportFile[]> {
  const ext = type === 'image/png' ? 'png' : 'jpg';
  const digits = String(doc.pages.length).length;
  const out: ExportFile[] = [];
  for (const [i, page] of doc.pages.entries()) {
    opt.signal?.throwIfAborted();
    // JPEG は透明にできないので白地にする（そのままだと黒くなる）
    const p = type === 'image/jpeg' && !page.bg ? { ...page, bg: '#ffffff' } : page;
    const c = renderPage(p, ctx, { scale: 1, final: true, pages: doc.pages });
    const blob = await toBlob(c, type);
    c.width = c.height = 0; // メモリをすぐ返す（iPad で多いページのとき）
    const base = opt.names ? safeName(opt.names(page, i)) : `${safeName(doc.name)}_${String(i + 1).padStart(digits, '0')}`;
    out.push({ name: `${base}.${ext}`, blob });
    opt.onPage?.(i + 1, doc.pages.length);
  }
  return out;
}

/** 複数のファイルを 1 つの ZIP にする（画像は圧縮済みなので、まとめるだけ） */
export async function zipFiles(files: ExportFile[]): Promise<Blob> {
  const data: Record<string, Uint8Array> = {};
  for (const f of files) {
    // 同じ名前があれば後ろに番号を付ける（上書きで消えないように）
    let name = f.name;
    for (let n = 2; name in data; n++) name = f.name.replace(/(\.[^.]*)?$/, (e) => ` (${n})${e}`);
    data[name] = new Uint8Array(await f.blob.arrayBuffer());
  }
  return new Blob([zipSync(data, { level: 0 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}

export interface ZipItem extends ExportFile {
  /** ZIP の中のフォルダ */
  dir: string;
}
/** 写真をフォルダに分けて 1 つの ZIP にする。1 枚ずつ書き足すので、枚数が多くても全部を一度にメモリに広げない */
export async function zipOf(items: ZipItem[]): Promise<Blob> {
  const out: Blob[] = [];
  let err: Error | null = null;
  const zip = new Zip((e, chunk) => {
    if (e) err = e;
    else out.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
  });
  const used = new Set<string>();
  for (const x of items) {
    const dir = safeName(x.dir.normalize('NFC')), base = x.name.normalize('NFC');
    let name = `${dir}/${base}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${dir}/${base.replace(/(\.[^.]*)?$/, (e) => ` (${n})${e}`)}`;
    used.add(name.toLowerCase());
    const f = new ZipPassThrough(name);
    zip.add(f);
    f.push(new Uint8Array(await x.blob.arrayBuffer()), true);
    if (err) throw err;
  }
  zip.end();
  if (err) throw err;
  return new Blob(out, { type: 'application/zip' });
}
