/**
 * 作品（Doc）の中身の操作。画面は持たない。
 *
 * どの関数も引数の Doc を書き換えず、変えたところだけ新しくした Doc を返す（③ の取り消しは前の Doc を取っておくだけでよい）。
 * 変わるところがなければ、渡された Doc をそのまま返す（=== で「変化なし」が分かる）。
 */
import type { Analysis, Ellipse } from '../detect';
import { ANGLES } from '../classify';
import { FONTS } from '../finish';
import {
  DOC_VERSION,
  NO_TONE,
  type Doc,
  type ImageLayer,
  type Layer,
  type LayerBase,
  type LayerKind,
  type LogoLayer,
  type Mode,
  type Page,
  type PhotoLabel,
  type PhotoLayer,
  type PhotoSource,
  type ShapeLayer,
  type TextLayer,
  type Tone,
} from './types';

/** 短いランダムな id */
export const uid = (): string => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

export type LayerOf<K extends LayerKind> = Extract<Layer, { kind: K }>;
/** レイヤーに当てる変更（id と種類は変えられない） */
export type LayerPatch = Partial<Omit<PhotoLayer, 'id' | 'kind'>> | Partial<Omit<TextLayer, 'id' | 'kind'>> | Partial<Omit<ShapeLayer, 'id' | 'kind'>> | Partial<Omit<ImageLayer, 'id' | 'kind'>> | Partial<Omit<LogoLayer, 'id' | 'kind'>>;

const PAGE_W = 1080;
const PAGE_H = 1350;
/** 術前・術後の色をそろえる強さの初期値（① の初期値と同じ） */
export const DEFAULT_COLOR_MATCH = 1;

/* ---------- 作る ---------- */

export function newPage(w = PAGE_W, h = PAGE_H, bg: string | null = '#ffffff'): Page {
  return { id: uid(), w, h, bg, bgImage: null, layers: [] };
}

export interface NewDocOptions {
  /** 最初のページの大きさ（省略時 1080×1350） */
  w?: number;
  h?: number;
  /** ページを渡すとそれを使う（w・h は見ない） */
  pages?: Page[];
  typeId?: string;
  clinicId?: string;
  patientPath?: string;
}
export function newDoc(mode: Mode, name: string, o: NewDocOptions = {}): Doc {
  const now = new Date().toISOString();
  return {
    v: DOC_VERSION,
    id: uid(),
    name,
    pages: o.pages?.length ? o.pages : [newPage(o.w, o.h)],
    from: { mode, ...(o.typeId ? { typeId: o.typeId } : {}), ...(o.clinicId ? { clinicId: o.clinicId } : {}) },
    ...(o.patientPath ? { patientPath: o.patientPath } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/** 種類ごとの初期値。ページの中央に置く。init で一部を上書きできる */
export function newLayer<K extends LayerKind>(kind: K, page: Pick<Page, 'w' | 'h'>, init: Partial<Omit<LayerOf<K>, 'id' | 'kind'>> = {}): LayerOf<K> {
  const short = Math.min(page.w, page.h);
  const base = (w: number, h: number): Omit<LayerBase, 'kind'> => {
    const bw = Math.max(1, Math.round(w));
    const bh = Math.max(1, Math.round(h));
    return { id: uid(), x: Math.round((page.w - bw) / 2), y: Math.round((page.h - bh) / 2), w: bw, h: bh, rot: 0, opacity: 1 };
  };
  const make = (): Layer => {
    switch (kind as LayerKind) {
      case 'photo':
        return {
          ...base(short * 0.6, short * 0.75),
          kind: 'photo',
          shotId: null,
          role: 'single',
          part: null,
          adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 },
          blurEyes: false,
          blackBg: 0,
          colorMatch: DEFAULT_COLOR_MATCH,
          tone: { ...NO_TONE },
          label: null,
          radius: 0,
          border: null,
        };
      case 'text': {
        const size = Math.max(8, Math.round(short * 0.06));
        return {
          ...base(page.w * 0.6, size * 1.4),
          kind: 'text',
          text: 'テキスト',
          font: FONTS[1].css,
          size,
          color: '#111111',
          weight: 700,
          align: 'center',
          vertical: false,
          lineHeight: 1.4,
          letterSpacing: 0,
          band: null,
          bullet: 'none',
          stroke: null,
        };
      }
      case 'shape':
        return { ...base(short * 0.3, short * 0.3), kind: 'shape', shape: 'rect', fill: '#e5b567', stroke: null, radius: 0 };
      case 'image':
        return { ...base(short * 0.35, short * 0.35), kind: 'image', src: '', clip: 'none', radius: 0, border: null };
      case 'logo':
        return { ...base(short * 0.35, short * 0.1), kind: 'logo', logoId: 'yoko' };
      case 'pen':
        return { ...base(short * 0.3, short * 0.1), kind: 'pen', pen: 'ball', color: '#111111', width: 8, smooth: 2, dash: 'solid', start: 'none', end: 'none', pts: [0.5, 0.5] };
    }
  };
  const made = make();
  const layer = { ...made, ...init, id: made.id, kind: made.kind } as LayerOf<K>;
  // 大きさだけ渡されたときも中央に置く
  if (init.x === undefined) layer.x = Math.round((page.w - layer.w) / 2);
  if (init.y === undefined) layer.y = Math.round((page.h - layer.h) / 2);
  return layer;
}

const deep = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** まるごとの写し（id も同じ） */
export const cloneDoc = (doc: Doc): Doc => deep(doc);

/** 別の作品として複製する（id を全部付け直す） */
export function duplicateDoc(doc: Doc, name = `${doc.name} のコピー`): Doc {
  const now = new Date().toISOString();
  const layers = relabel(doc.pages.flatMap((p) => p.layers));
  let i = 0;
  const pages = doc.pages.map((p) => ({ ...deep(p), id: uid(), layers: p.layers.map(() => layers[i++]) }));
  return { ...deep({ ...doc, pages: [] }), id: uid(), name, pages, createdAt: now, updatedAt: now };
}

/**
 * レイヤーの写しを作り、id・グループ・ペアを付け直す。
 * ペアは前後の両方を写したときだけ新しいペアにする。片方だけなら元のペアのまま（前後で同じ値、を保つ）。
 */
function relabel(layers: Layer[]): Layer[] {
  const roles = new Map<string, Set<string>>();
  for (const l of layers) if (l.kind === 'photo' && l.pairId) roles.set(l.pairId, (roles.get(l.pairId) ?? new Set()).add(l.role));
  const groups = new Map<string, string>();
  const pairs = new Map<string, string>();
  const fresh = (m: Map<string, string>, k: string) => (m.has(k) || m.set(k, uid()), m.get(k)!);
  return layers.map((l) => {
    const c = { ...deep(l), id: uid() };
    if (c.groupId) c.groupId = fresh(groups, c.groupId);
    if (c.kind === 'photo' && c.pairId && roles.get(c.pairId)!.size > 1) c.pairId = fresh(pairs, c.pairId);
    return c;
  });
}

/* ---------- 共通 ---------- */

const touch = (doc: Doc, pages: Page[]): Doc => ({ ...doc, pages, updatedAt: new Date().toISOString() });

/** 各ページのレイヤーを変える。どのページも変わらなければ元の Doc */
function mapLayers(doc: Doc, f: (layers: Layer[], page: Page) => Layer[]): Doc {
  let changed = false;
  const pages = doc.pages.map((p) => {
    const layers = f(p.layers, p);
    if (layers === p.layers || (layers.length === p.layers.length && layers.every((l, i) => l === p.layers[i]))) return p;
    changed = true;
    return { ...p, layers };
  });
  return changed ? touch(doc, pages) : doc;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function moveItem<T>(list: T[], from: number, to: number): T[] {
  const i = clamp(Math.round(to), 0, list.length - 1);
  if (from < 0 || from === i) return list;
  const out = list.slice();
  out.splice(i, 0, out.splice(from, 1)[0]);
  return out;
}

export const findPage = (doc: Doc, pageId: string): Page | undefined => doc.pages.find((p) => p.id === pageId);
export function findLayer(doc: Doc, layerId: string): { page: Page; layer: Layer; index: number } | undefined {
  for (const page of doc.pages) {
    const index = page.layers.findIndex((l) => l.id === layerId);
    if (index >= 0) return { page, layer: page.layers[index], index };
  }
  return undefined;
}
/** 同じペアの写真欄（自分も含む。別々のファイルの型ではページをまたぐ） */
export function pairLayers(doc: Doc, layerId: string): PhotoLayer[] {
  const l = findLayer(doc, layerId)?.layer;
  if (!l || l.kind !== 'photo') return [];
  if (!l.pairId) return [l];
  return doc.pages.flatMap((p) => p.layers).filter((x): x is PhotoLayer => x.kind === 'photo' && x.pairId === l.pairId);
}

/* ---------- ページ ---------- */

/** ページを足す（index を省くと最後） */
export function addPage(doc: Doc, page: Page = newPage(doc.pages[0]?.w, doc.pages[0]?.h), index = doc.pages.length): Doc {
  const pages = doc.pages.slice();
  pages.splice(clamp(index, 0, pages.length), 0, page);
  return touch(doc, pages);
}
/** ページを複製して、すぐ後ろに入れる */
export function duplicatePage(doc: Doc, pageId: string): Doc {
  const i = doc.pages.findIndex((p) => p.id === pageId);
  if (i < 0) return doc;
  const p = doc.pages[i];
  return addPage(doc, { ...deep(p), id: uid(), layers: relabel(p.layers) }, i + 1);
}
/** ページを消す（最後の 1 ページは消さない） */
export function removePage(doc: Doc, pageId: string): Doc {
  const pages = doc.pages.filter((p) => p.id !== pageId);
  return pages.length && pages.length < doc.pages.length ? touch(doc, pages) : doc;
}
export function movePage(doc: Doc, pageId: string, toIndex: number): Doc {
  const pages = moveItem(doc.pages, doc.pages.findIndex((p) => p.id === pageId), toIndex);
  return pages === doc.pages ? doc : touch(doc, pages);
}
/** ページの大きさ・背景を変える */
export function updatePage(doc: Doc, pageId: string, patch: Partial<Pick<Page, 'w' | 'h' | 'bg' | 'bgImage'>>): Doc {
  if (!findPage(doc, pageId)) return doc;
  return touch(doc, doc.pages.map((p) => (p.id === pageId ? { ...p, ...patch } : p)));
}

/* ---------- レイヤー ---------- */

/** レイヤーを足す（index を省くと一番前） */
export function addLayers(doc: Doc, pageId: string, add: Layer | Layer[], index?: number): Doc {
  const list = Array.isArray(add) ? add : [add];
  if (!list.length) return doc;
  return mapLayers(doc, (ls, p) => {
    if (p.id !== pageId) return ls;
    const out = ls.slice();
    out.splice(clamp(index ?? ls.length, 0, ls.length), 0, ...list);
    return out;
  });
}
/** 選んだレイヤーに同じ変更を当てる（id と種類は変わらない） */
export function updateLayers(doc: Doc, ids: string | string[], patch: LayerPatch | ((l: Layer) => LayerPatch)): Doc {
  const set = new Set(typeof ids === 'string' ? [ids] : ids);
  return mapLayers(doc, (ls) => ls.map((l) => (set.has(l.id) ? ({ ...l, ...(typeof patch === 'function' ? patch(l) : patch), id: l.id, kind: l.kind } as Layer) : l)));
}
/** まとめた相手がいなくなったグループをほどく */
function tidyGroups(layers: Layer[]): Layer[] {
  const n = new Map<string, number>();
  for (const l of layers) if (l.groupId) n.set(l.groupId, (n.get(l.groupId) ?? 0) + 1);
  return layers.map((l) => (l.groupId && n.get(l.groupId)! < 2 ? ungrouped(l) : l));
}
function ungrouped(l: Layer): Layer {
  const { groupId: _, ...rest } = l;
  return rest as Layer;
}
export function removeLayers(doc: Doc, ids: string | string[]): Doc {
  const set = new Set(typeof ids === 'string' ? [ids] : ids);
  return mapLayers(doc, (ls) => (ls.some((l) => set.has(l.id)) ? tidyGroups(ls.filter((l) => !set.has(l.id))) : ls));
}
/** 複製して、それぞれのページの元のレイヤーのすぐ前に少しずらして置く。ids は新しいレイヤー */
export function duplicateLayers(doc: Doc, ids: string | string[], offset = 24): { doc: Doc; ids: string[] } {
  const set = new Set(typeof ids === 'string' ? [ids] : ids);
  const src = doc.pages.flatMap((p) => p.layers).filter((l) => set.has(l.id));
  const copies = relabel(src).map((l) => ({ ...l, x: l.x + offset, y: l.y + offset }));
  const byId = new Map(src.map((l, i) => [l.id, copies[i]]));
  const next = mapLayers(doc, (ls) => {
    const mine = ls.filter((l) => byId.has(l.id));
    if (!mine.length) return ls;
    const at = ls.indexOf(mine[mine.length - 1]) + 1;
    return [...ls.slice(0, at), ...mine.map((l) => byId.get(l.id)!), ...ls.slice(at)];
  });
  return { doc: next, ids: copies.map((l) => l.id) };
}
/** 重なりの位置を決めて動かす（0 = 一番後ろ）。一覧のドラッグ用 */
export function moveLayer(doc: Doc, layerId: string, toIndex: number): Doc {
  return mapLayers(doc, (ls) => moveItem(ls, ls.findIndex((l) => l.id === layerId), toIndex));
}
export type StackMove = 'front' | 'back' | 'forward' | 'backward';
/** 最前面へ・最背面へ・1 つ前へ・1 つ後ろへ（選んだもの同士の順は保つ） */
export function restackLayers(doc: Doc, ids: string | string[], to: StackMove): Doc {
  const set = new Set(typeof ids === 'string' ? [ids] : ids);
  const on = (l: Layer) => set.has(l.id);
  return mapLayers(doc, (ls) => {
    if (!ls.some(on)) return ls;
    if (to === 'front') return [...ls.filter((l) => !on(l)), ...ls.filter(on)];
    if (to === 'back') return [...ls.filter(on), ...ls.filter((l) => !on(l))];
    const out = ls.slice();
    if (to === 'forward') {
      for (let i = out.length - 2; i >= 0; i--) if (on(out[i]) && !on(out[i + 1])) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    } else {
      for (let i = 1; i < out.length; i++) if (on(out[i]) && !on(out[i - 1])) [out[i], out[i - 1]] = [out[i - 1], out[i]];
    }
    return out;
  });
}
/** 同じページの 2 つ以上をまとめる。重なりは一番前のものの位置に集める */
export function groupLayers(doc: Doc, ids: string[]): Doc {
  const set = new Set(ids);
  return mapLayers(doc, (ls) => {
    const mine = ls.filter((l) => set.has(l.id));
    if (mine.length < 2) return ls;
    const groupId = uid();
    const top = ls.indexOf(mine[mine.length - 1]);
    const rest = (part: Layer[]) => part.filter((l) => !set.has(l.id));
    return tidyGroups([...rest(ls.slice(0, top)), ...mine.map((l) => ({ ...l, groupId })), ...rest(ls.slice(top + 1))]);
  });
}
/** 選んだレイヤーが入っているグループをほどく */
export function ungroupLayers(doc: Doc, ids: string | string[]): Doc {
  const set = new Set(typeof ids === 'string' ? [ids] : ids);
  return mapLayers(doc, (ls) => {
    const gs = new Set(ls.filter((l) => set.has(l.id) && l.groupId).map((l) => l.groupId));
    return gs.size ? ls.map((l) => (l.groupId && gs.has(l.groupId) ? ungrouped(l) : l)) : ls;
  });
}
/** 明るさ・色味を、前後ペアの両方に同じ値で当てる（ペアでなければその 1 枚）。一部の項目だけ渡してもよい */
export function setPairTone(doc: Doc, layerId: string, tone: Partial<Tone>): Doc {
  const list = pairLayers(doc, layerId);
  const self = list.find((l) => l.id === layerId);
  if (!self) return doc;
  const next = toTone({ ...self.tone, ...tone });
  return updateLayers(doc, list.map((l) => l.id), () => ({ tone: { ...next } }));
}

/* ---------- 壊れた・古いデータを今の形にそろえる ---------- */

type Obj = Record<string, unknown>;
export const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const obj = (x: unknown): Obj => (isObj(x) ? x : {});
export const toNum = (x: unknown, d: number, lo = -1e5, hi = 1e5) => (typeof x === 'number' && Number.isFinite(x) ? clamp(x, lo, hi) : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);
const oneOf = <T>(x: unknown, list: readonly T[], d: T): T => (list.includes(x as T) ? (x as T) : d);
const strOrNull = (x: unknown, d: string | null) => (x === null || typeof x === 'string' ? x : d);
const line = (x: unknown) => (isObj(x) && toNum(x.width, 0, 0) > 0 ? { width: toNum(x.width, 0, 0), color: str(x.color, '#ffffff') } : null);
const MAX_SIDE = 8000;

function toTone(x: unknown): Tone {
  const o = obj(x);
  const v = (k: keyof Tone) => toNum(o[k], 0, -100, 100);
  return { brightness: v('brightness'), contrast: v('contrast'), saturation: v('saturation'), warmth: v('warmth') };
}
export function normalizeLabelStyle(x: unknown): Omit<PhotoLabel, 'text'> | null {
  if (!isObj(x)) return null;
  return {
    style: oneOf(x.style, ['corner', 'band', 'box'] as const, 'corner'),
    pos: oneOf(x.pos, ['tl', 'tr', 'bl', 'br', 'bc', 'tc'] as const, 'bl'),
    size: toNum(x.size, 5, 0.5, 50),
    color: str(x.color, '#ffffff'),
    ...(typeof x.bandColor === 'string' ? { bandColor: x.bandColor } : {}),
  };
}

/** 手で動かしたぼかしの位置。1 つでも壊れていれば捨てて自動の位置に戻す（目が出てしまわないように） */
function toBlurs(x: unknown): Pick<PhotoLayer, 'blurs'> {
  const o = obj(x);
  if (typeof o.shot !== 'string' || !Array.isArray(o.eyes)) return {};
  const ok = (e: unknown): e is Ellipse => isObj(e) && [e.cx, e.cy, e.rx, e.ry].every((n) => typeof n === 'number' && Number.isFinite(n)) && (e.rx as number) > 0 && (e.ry as number) > 0;
  return o.eyes.every(ok) ? { blurs: { shot: o.shot, eyes: o.eyes.map(({ cx, cy, rx, ry }) => ({ cx, cy, rx, ry })), ...(o.own === true && { own: true as const }) } } : {};
}

/** ぼかしの大きさと強さ。大きさは 1 つでも壊れていれば捨てる */
function toBlurTune(x: Record<string, unknown>): Pick<PhotoLayer, 'blurStrength' | 'blurScale'> {
  const ok = (e: unknown): e is { w: number; h: number } => isObj(e) && [e.w, e.h].every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  const sc = x.blurScale;
  return {
    ...(typeof x.blurStrength === 'number' && Number.isFinite(x.blurStrength) ? { blurStrength: toNum(x.blurStrength, BLUR_STRENGTH, 1, 10) } : {}),
    ...(Array.isArray(sc) && sc.length && sc.every(ok) ? { blurScale: sc.map(({ w, h }) => ({ w, h })) } : {}),
  };
}

function normalizeLayer(x: unknown, page: Page): Layer | null {
  if (!isObj(x)) return null;
  const kind = x.kind as LayerKind;
  if (!(['photo', 'text', 'shape', 'image', 'logo', 'pen'] as const).includes(kind)) return null;
  const d = newLayer(kind, page);
  const base = {
    id: str(x.id, '') || d.id,
    x: toNum(x.x, d.x),
    y: toNum(x.y, d.y),
    w: toNum(x.w, d.w, 1),
    h: toNum(x.h, d.h, 1),
    rot: toNum(x.rot, 0),
    opacity: toNum(x.opacity, 1, 0, 1),
    ...(typeof x.name === 'string' && x.name ? { name: x.name } : {}),
    ...(x.hidden === true ? { hidden: true } : {}),
    ...(x.locked === true ? { locked: true } : {}),
    ...(typeof x.groupId === 'string' && x.groupId ? { groupId: x.groupId } : {}),
  };
  const dl = d as Layer;
  switch (dl.kind) {
    case 'photo': {
      const a = obj(x.adjust);
      const label = normalizeLabelStyle(x.label);
      const hint = oneOf(x.angleHint, [...ANGLES, undefined], undefined);
      return {
        ...base,
        kind: 'photo',
        shotId: typeof x.shotId === 'string' && x.shotId ? x.shotId : null,
        role: oneOf(x.role, ['before', 'after', 'single'] as const, 'single'),
        ...(hint ? { angleHint: hint } : {}),
        ...(typeof x.pairId === 'string' && x.pairId ? { pairId: x.pairId } : {}),
        part: oneOf(x.part, ['eyes', 'mouth', 'nose', 'chin', null] as const, null),
        adjust: { zoom: toNum(a.zoom, 1, 0.05, 50), dx: toNum(a.dx, 0), dy: toNum(a.dy, 0), rot: toNum(a.rot, 0) },
        blurEyes: x.blurEyes === true,
        ...toBlurs(x.blurs),
        ...toBlurTune(x),
        blackBg: toNum(x.blackBg, 0, 0, 100),
        ...(x.clear === true ? { clear: true } : {}),
        colorMatch: toNum(x.colorMatch, dl.colorMatch, 0, 1),
        tone: toTone(x.tone),
        label: label && typeof obj(x.label).text === 'string' ? { text: obj(x.label).text as string, ...label } : null,
        radius: toNum(x.radius, 0, 0),
        border: line(x.border),
      };
    }
    case 'text': {
      const colors = Object.entries(obj(x.lineColors)).filter(([k, v]) => /^\d+$/.test(k) && typeof v === 'string') as [string, string][];
      const sizes = Object.entries(obj(x.lineSizes)).filter(([k, v]) => /^\d+$/.test(k) && typeof v === 'number' && v >= 0.2 && v <= 5) as [string, number][];
      return {
        ...base,
        kind: 'text',
        text: str(x.text, ''),
        font: str(x.font, dl.font),
        size: toNum(x.size, dl.size, 1, 2000),
        color: str(x.color, dl.color),
        weight: oneOf(x.weight, [400, 500, 700, 900] as const, dl.weight),
        align: oneOf(x.align, ['left', 'center', 'right', 'justify'] as const, dl.align),
        vertical: x.vertical === true,
        lineHeight: toNum(x.lineHeight, dl.lineHeight, 0.5, 10),
        letterSpacing: toNum(x.letterSpacing, 0),
        band: isObj(x.band) ? { color: str(x.band.color, '#111111'), padding: toNum(x.band.padding, 0, 0), radius: toNum(x.band.radius, 0, 0), ...(toNum(x.band.opacity, 1, 0, 1) < 1 ? { opacity: toNum(x.band.opacity, 1, 0, 1) } : {}) } : null,
        bullet: oneOf(x.bullet, ['none', 'check', 'dot'] as const, 'none'),
        ...(sizes.length ? { lineSizes: Object.fromEntries(sizes) as Record<number, number> } : {}),
        ...(colors.length ? { lineColors: Object.fromEntries(colors) as Record<number, string> } : {}),
        stroke: line(x.stroke),
      };
    }
    case 'shape':
      return {
        ...base,
        kind: 'shape',
        shape: oneOf(x.shape, ['rect', 'ellipse', 'triangle', 'line', 'arrow', 'chevron'] as const, 'rect'),
        fill: strOrNull(x.fill, dl.fill),
        stroke: line(x.stroke),
        radius: toNum(x.radius, 0, 0),
      };
    case 'pen': {
      // 点が 1 つでも壊れていると線がどこへ飛ぶか分からないので、その線ごと捨てる
      const pts = x.pts;
      if (!Array.isArray(pts) || pts.length < 2 || pts.length % 2 || !pts.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
      const ends = ['none', 'arrow', 'round', 'bar'] as const;
      return {
        ...base,
        kind: 'pen',
        pen: oneOf(x.pen, ['ball', 'pencil', 'marker'] as const, 'ball'),
        color: str(x.color, dl.color),
        width: toNum(x.width, dl.width, 0.5, 1000),
        smooth: oneOf(x.smooth, [0, 1, 2, 3] as const, 0),
        dash: oneOf(x.dash, ['solid', 'dash', 'dot'] as const, 'solid'),
        start: oneOf(x.start, ends, 'none'),
        end: oneOf(x.end, ends, 'none'),
        pts: pts as number[],
        ...(x.arch === true && pts.length === 6 ? { arch: true as const } : {}),
      };
    }
    case 'image':
      return { ...base, kind: 'image', src: str(x.src, ''), clip: oneOf(x.clip, ['none', 'circle', 'rounded', 'square'] as const, 'none'), radius: toNum(x.radius, 0, 0), border: line(x.border) };
    case 'logo':
      return { ...base, kind: 'logo', logoId: str(x.logoId, dl.logoId), ...(typeof x.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(x.color) ? { color: x.color } : {}) };
  }
}

/** 保存した JSON（古い・壊れた・別物）を今の形の作品にする。落ちない。分からないレイヤーは捨てる */
export function normalizeDoc(x: unknown): Doc {
  const o = obj(x);
  const from = obj(o.from);
  const seen = new Set<string>();
  /** 同じ id が 2 つあると選択や更新が混ざるので、後ろの方を付け直す */
  const unique = (id: string) => {
    let v = id;
    while (!v || seen.has(v)) v = uid();
    seen.add(v);
    return v;
  };
  const pages: Page[] = (Array.isArray(o.pages) ? o.pages : []).filter(isObj).map((p) => {
    const page = newPage(Math.round(toNum(p.w, PAGE_W, 1, MAX_SIDE)), Math.round(toNum(p.h, PAGE_H, 1, MAX_SIDE)), strOrNull(p.bg, '#ffffff'));
    page.id = unique(str(p.id, ''));
    if (isObj(p.bgImage) && typeof p.bgImage.src === 'string' && p.bgImage.src) page.bgImage = { src: p.bgImage.src, fit: oneOf(p.bgImage.fit, ['cover', 'contain'] as const, 'cover') };
    const layers = (Array.isArray(p.layers) ? p.layers : []).map((l) => normalizeLayer(l, page)).filter((l): l is Layer => l !== null);
    page.layers = tidyGroups(layers.map((l) => ({ ...l, id: unique(l.id) })));
    return page;
  });
  const doc = newDoc(oneOf(from.mode, ['moriya', 'assistant', 'manual'] as const, 'manual'), str(o.name, '') || '名前のない作品', {
    pages,
    typeId: str(from.typeId, ''),
    clinicId: str(from.clinicId, ''),
    patientPath: str(o.patientPath, ''),
  });
  const date = (v: unknown, d: string) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : d);
  doc.id = str(o.id, '') || doc.id;
  doc.createdAt = date(o.createdAt, doc.createdAt);
  doc.updatedAt = date(o.updatedAt, doc.createdAt);
  if (o.toneWarned === true) doc.toneWarned = true;
  return doc;
}

/* ---------- 目元ぼかし ---------- */

/** 目元ぼかしの強さの初めの値（① の初期値と同じ） */
export const BLUR_STRENGTH = 6;
/** 1 つの目のぼかし。w・h = 自動の大きさに対する倍率、dx・dy = 自動の位置からのずれ（自動の横の半径を 1 とする） */
export interface EyeTune { w: number; h: number; dx: number; dy: number }
type EyeBase = Pick<Analysis, 'w' | 'h' | 'eyes' | 'faceW' | 'cx'>;
/** 解析のない写真は、目が見つからない写真として扱う */
export const eyeBase = (s: PhotoSource): EyeBase => s.analysis ?? { w: s.photo.width, h: s.photo.height, eyes: [], faceW: 0, cx: s.photo.width / 2 };

/** 倍率 1・ずれ 0 のときの楕円。目が見つからない写真では、顔のありそうな所（手で置くときの目安） */
export function eyeRef(a: EyeBase, i: number): Ellipse {
  const e = a.eyes[i];
  if (e) return e;
  const fw = a.faceW || a.w * 0.5;
  return { cx: a.cx + (i ? 1 : -1) * fw * 0.22, cy: a.h * 0.42, rx: fw * 0.16, ry: fw * 0.096 };
}
/** 実際にぼかす楕円（写真の座標）。手で直したものがあればそれ、無ければ自動の位置に大きさの倍率だけかける */
export function blurEllipses(l: Pick<PhotoLayer, 'shotId' | 'blurs' | 'blurScale'>, a: EyeBase): Ellipse[] {
  if (l.blurs && l.blurs.shot === l.shotId) return l.blurs.eyes;
  const sc = l.blurScale;
  if (!sc?.length) return a.eyes;
  return a.eyes.map((e, i) => ({ ...e, rx: e.rx * (sc[i] ?? sc[0]).w, ry: e.ry * (sc[i] ?? sc[0]).h }));
}
export const eyeTunes = (l: PhotoLayer, a: EyeBase): EyeTune[] =>
  blurEllipses(l, a).map((e, i) => {
    const r = eyeRef(a, i);
    return { w: e.rx / r.rx, h: e.ry / r.ry, dx: (e.cx - r.cx) / r.rx, dy: (e.cy - r.cy) / r.rx };
  });
/** 直した値を写真欄に入れる */
export const setEyeTunes = (l: PhotoLayer, a: EyeBase, t: EyeTune[]): PhotoLayer => ({
  ...l,
  blurScale: t.length ? t.map(({ w, h }) => ({ w, h })) : l.blurScale,
  blurs: l.shotId && t.length
    ? { shot: l.shotId, eyes: t.map((x, i) => { const r = eyeRef(a, i); return { cx: r.cx + x.dx * r.rx, cy: r.cy + x.dy * r.rx, rx: r.rx * x.w, ry: r.ry * x.h }; }), ...(l.blurs?.own && l.blurs.shot === l.shotId && { own: true as const }) }
    : undefined,
});
/** ぼかしを足す・消す。残りの楕円の位置と大きさは変えない */
export function setEllipses(l: PhotoLayer, a: EyeBase, eyes: Ellipse[]): PhotoLayer {
  if (!l.shotId) return l;
  const n: PhotoLayer = { ...l, blurs: { shot: l.shotId, eyes, own: true } };
  return { ...n, blurScale: eyes.length ? eyeTunes(n, a).map(({ w, h }) => ({ w, h })) : undefined };
}
