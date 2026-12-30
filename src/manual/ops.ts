/**
 * 画面で使う小さな操作（すべてイミュータブル。作品を渡すと、直した新しい作品を返す）と、箱の計算。
 */
import { NO_TONE } from '../doc/types';
import { boxOf, nearLine } from '../doc/pen';
import type { Pt } from '../doc/pen';
import type { Doc, Layer, Page, PenLayer, PhotoLayer, ShapeLayer, TextLayer } from '../doc/types';
import { measureText } from './deps';

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const R = Math.PI / 180;
/** 色が明るいか（上に重ねる色を白か黒で決めるため）。透明は暗いものとして扱う */
export const isLight = (color: string | null | undefined): boolean => {
  const n = parseInt((color ?? '#000000').slice(1).replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3'), 16);
  return (n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 150;
};

/* ---------- 作品・ページ ---------- */
export const mapPage = (d: Doc, i: number, f: (p: Page) => Page): Doc => ({ ...d, pages: d.pages.map((p, j) => (j === i ? f(p) : p)) });
export const mapLayers = (p: Page, ids: Set<string>, f: (l: Layer) => Layer): Page => ({ ...p, layers: p.layers.map((l) => (ids.has(l.id) ? f(l) : l)) });

/** 複製したレイヤーに新しい id を振る。まとまり・前後ペアも、複製どうしの新しい組にする */
export function freshIds(layers: Layer[]): Layer[] {
  const m = new Map<string, string>();
  const re = (k: string) => m.get(k) ?? (m.set(k, uid()), m.get(k)!);
  const roles = (k: string) => new Set(layers.flatMap((l) => (l.kind === 'photo' && l.pairId === k ? [l.role] : []))).size;
  return layers.map((l) => {
    const n = { ...structuredClone(l), id: uid() };
    if (n.groupId) n.groupId = re('g' + n.groupId);
    // 片方だけ複製したときは元のペアのまま（術前・術後の明るさ・色味が、いつも同じ値になるように）
    if (n.kind === 'photo' && n.pairId && roles(n.pairId) > 1) n.pairId = re('p' + n.pairId);
    return n;
  });
}
export const copyPage = (p: Page): Page => ({ ...structuredClone(p), id: uid(), layers: freshIds(p.layers) });

/** ページの大きさを変える。fit = 中身も同じ割合で拡大縮小して真ん中に置く */
export function resizePage(p: Page, w: number, h: number, fit: boolean): Page {
  if (!fit) return { ...p, w, h };
  const k = Math.min(w / p.w, h / p.h);
  const ox = (w - p.w * k) / 2, oy = (h - p.h * k) / 2;
  return { ...p, w, h, layers: p.layers.map((l) => moveBy(scaleAbout(l, k, 0, 0), ox, oy)) };
}

/* ---------- 重なり順 ---------- */
export type Order = 'front' | 'back' | 'up' | 'down';
export function reorder(p: Page, ids: Set<string>, how: Order): Page {
  const L = [...p.layers];
  const pick = L.filter((l) => ids.has(l.id));
  const rest = L.filter((l) => !ids.has(l.id));
  if (how === 'front') return { ...p, layers: [...rest, ...pick] };
  if (how === 'back') return { ...p, layers: [...pick, ...rest] };
  if (how === 'up') {
    for (let i = L.length - 2; i >= 0; i--) if (ids.has(L[i].id) && !ids.has(L[i + 1].id)) [L[i], L[i + 1]] = [L[i + 1], L[i]];
  } else for (let i = 1; i < L.length; i++) if (ids.has(L[i].id) && !ids.has(L[i - 1].id)) [L[i], L[i - 1]] = [L[i - 1], L[i]];
  return { ...p, layers: L };
}
/** id のレイヤーを、下から数えて to 番目に置く（to は抜いた後の並びでの番号） */
export function moveTo(p: Page, id: string, to: number): Page {
  const l = p.layers.find((x) => x.id === id);
  if (!l) return p;
  const rest = p.layers.filter((x) => x.id !== id);
  rest.splice(clamp(to, 0, rest.length), 0, l);
  return { ...p, layers: rest };
}
/** まとめる: 一番上のものの位置に寄せて、同じ groupId を付ける */
export function group(p: Page, ids: Set<string>): Page {
  const g = uid();
  const pick = p.layers.filter((l) => ids.has(l.id)).map((l) => ({ ...l, groupId: g }));
  const top = p.layers.reduce((a, l, i) => (ids.has(l.id) ? i : a), -1);
  const before = p.layers.slice(0, top + 1).filter((l) => !ids.has(l.id));
  return { ...p, layers: [...before, ...pick, ...p.layers.slice(top + 1)] };
}
export const ungroup = (p: Page, ids: Set<string>): Page => mapLayers(p, ids, (l) => ({ ...l, groupId: undefined }));

/* ---------- 箱 ---------- */
export interface Box { x: number; y: number; w: number; h: number }
export function rot(x: number, y: number, deg: number): [number, number] {
  const c = Math.cos(deg * R), s = Math.sin(deg * R);
  return [x * c - y * s, x * s + y * c];
}
export const isLine = (l: Layer) => l.kind === 'shape' && (l.shape === 'line' || l.shape === 'arrow');
/** 曲線の 3 点（始まり・頂点・終わり）をページの座標で */
export const archPts = (l: PenLayer): Pt[] => [0, 2, 4].map((i) => {
  const [x, y] = rot((l.pts[i] - 0.5) * l.w, (l.pts[i + 1] - 0.5) * l.h, l.rot);
  return { x: l.x + l.w / 2 + x, y: l.y + l.h / 2 + y };
});
/** 曲線を 3 点で置き直す（回転は点の位置に含める） */
export const setArch = (l: PenLayer, p: Pt[]): PenLayer => ({ ...l, ...boxOf(p, l.width, true), rot: 0 });
/** 回転も含めて囲む箱 */
export function aabb(l: Layer): Box {
  const c = Math.abs(Math.cos(l.rot * R)), s = Math.abs(Math.sin(l.rot * R));
  const w = l.w * c + l.h * s, h = l.w * s + l.h * c;
  return { x: l.x + l.w / 2 - w / 2, y: l.y + l.h / 2 - h / 2, w, h };
}
export function union(bs: Box[]): Box {
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
}
/** box = 手描きの線も、線の上だけでなく箱の中ならどこでも当たりにする */
export function hit(l: Layer, x: number, y: number, pad: number, box = false): boolean {
  const [dx, dy] = rot(x - (l.x + l.w / 2), y - (l.y + l.h / 2), -l.rot);
  // 顔を囲んだ丸などの中にある写真も押せるように、線の近くだけを当たりにする
  if (l.kind === 'pen' && !box) return nearLine(l, dx + l.w / 2, dy + l.h / 2) <= l.width / 2 + pad;
  const px = Math.max(0, pad - l.w / 2), py = Math.max(0, pad - l.h / 2);
  return Math.abs(dx) <= l.w / 2 + px && Math.abs(dy) <= l.h / 2 + py;
}
export const moveBy = <T extends Layer>(l: T, dx: number, dy: number): T => ({ ...l, x: l.x + dx, y: l.y + dy });
/** (ax, ay) を動かさずに k 倍する（縦横比はそのまま。文字は文字の大きさも） */
export function scaleAbout(l: Layer, k: number, ax: number, ay: number): Layer {
  const cx = ax + (l.x + l.w / 2 - ax) * k, cy = ay + (l.y + l.h / 2 - ay) * k;
  const w = l.w * k, h = l.h * k;
  const n = { ...l, w, h, x: cx - w / 2, y: cy - h / 2 };
  if (n.kind === 'text') {
    n.size *= k;
    n.letterSpacing *= k;
    if (n.band) n.band = { ...n.band, padding: n.band.padding * k, radius: n.band.radius * k };
    if (n.stroke) n.stroke = { ...n.stroke, width: n.stroke.width * k };
  } else if (n.kind === 'pen') n.width *= k;
  else if (n.kind !== 'logo') n.radius *= k;
  return n;
}
export function rotateAbout(l: Layer, deg: number, ax: number, ay: number): Layer {
  const [dx, dy] = rot(l.x + l.w / 2 - ax, l.y + l.h / 2 - ay, deg);
  return { ...l, x: ax + dx - l.w / 2, y: ay + dy - l.h / 2, rot: normDeg(l.rot + deg) };
}
export const normDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
/** 左右反転できるもの（ペン・曲線・図形だけ。写真と文字は裏返さない） */
export const canFlip = (l: Layer): l is PenLayer | ShapeLayer => l.kind === 'pen' || l.kind === 'shape';
/** 縦の線 x = ax をはさんで左右を裏返す */
export function flipAbout(l: Layer, ax: number): Layer {
  if (!canFlip(l)) return l;
  const x = 2 * ax - l.x - l.w;
  if (l.kind === 'pen') return { ...l, x, rot: normDeg(-l.rot), pts: l.pts.map((v, i) => (i % 2 ? v : 1 - v)) };
  // 矢印と山かっこは向きがあるので、裏返しは回転で表す（上下は対称）
  return { ...l, x, rot: normDeg((l.shape === 'arrow' || l.shape === 'chevron' ? 180 : 0) - l.rot) };
}
/** 前後ペアの 2 枚（同じページにあって、回していないとき） */
export function pairOf(p: Page, id: string | undefined): [PhotoLayer, PhotoLayer] | null {
  const a = p.layers.filter((l): l is PhotoLayer => l.kind === 'photo' && !!id && l.pairId === id);
  const b = a.find((l) => l.role === 'before'), c = a.find((l) => l.role === 'after');
  return a.length === 2 && b && c && !a.some((l) => l.rot || l.locked) ? [b, c] : null;
}
export const stacked = ([a, b]: [PhotoLayer, PhotoLayer]) => Math.abs(a.y + a.h / 2 - b.y - b.h / 2) > Math.abs(a.x + a.w / 2 - b.x - b.w / 2);
/** 前後の写真を、今と同じ範囲の中で上下（術前が上）か左右（術前が左）に並べ直す */
export function layPair(p: Page, id: string, col: boolean): Page {
  const two = pairOf(p, id);
  if (!two || stacked(two) === col) return p;
  const [a, b] = two, u = union([a, b]);
  const gap = Math.max(0, stacked(two) ? Math.max(b.y - a.y - a.h, a.y - b.y - b.h) : Math.max(b.x - a.x - a.w, a.x - b.x - b.w));
  const w = col ? u.w : (u.w - gap) / 2, h = col ? (u.h - gap) / 2 : u.h;
  const put = (l: PhotoLayer, second: boolean): PhotoLayer => ({
    ...l, w, h,
    x: u.x + (second && !col ? w + gap : 0), y: u.y + (second && col ? h + gap : 0),
    // 手で動かした分は、ページの上の同じ長さのまま引き継ぐ
    adjust: { ...l.adjust, dx: (l.adjust.dx * l.w) / w, dy: (l.adjust.dy * l.h) / h },
    radius: Math.min(l.radius, w / 2, h / 2),
  });
  return { ...p, layers: p.layers.map((l) => (l.id === a.id ? put(a, false) : l.id === b.id ? put(b, true) : l)) };
}
/** 辺の取っ手: 反対の辺を止めたまま、幅か高さだけ変える（回転していてもその向きに沿って） */
export function setEdge(l: Layer, edge: 'l' | 'r' | 't' | 'b', size: number): Layer {
  const horizontal = edge === 'l' || edge === 'r';
  const dw = horizontal ? size - l.w : 0, dh = horizontal ? 0 : size - l.h;
  const sg = edge === 'l' || edge === 't' ? -1 : 1;
  const [sx, sy] = rot((dw / 2) * sg, (dh / 2) * sg, l.rot);
  const w = l.w + dw, h = l.h + dh;
  return { ...l, w, h, x: l.x + l.w / 2 + sx - w / 2, y: l.y + l.h / 2 + sy - h / 2 };
}
/** 文字の箱を、中の文字に合わせて伸び縮みさせる（横書きは高さ、縦書きは幅。書き出しの辺は動かさない） */
export function fitText(l: TextLayer): TextLayer {
  const m = measureText(l);
  return setEdge(l, l.vertical ? 'l' : 'b', Math.max(l.size, l.vertical ? m.w : m.h)) as TextLayer;
}

/* ---------- 写真 ---------- */
export const toneUsed = (l: Layer) => l.kind === 'photo' && Object.values(l.tone).some((v) => v !== 0);
/**
 * 同じ pairId の写真は、明るさ・色味・色合わせを必ず同じ値にする（医療広告ガイドライン）。術前の値に合わせる。
 * 貼り付けや、別の画面で作った作品の読み込みで、ずれたまま残らないようにする最後の守り。変わらなければ元の作品を返す
 */
export function evenPairs(d: Doc): Doc {
  const lead = new Map<string, PhotoLayer>();
  for (const l of d.pages.flatMap((p) => p.layers))
    if (l.kind === 'photo' && l.pairId && (!lead.has(l.pairId) || (l.role === 'before' && lead.get(l.pairId)!.role !== 'before'))) lead.set(l.pairId, l);
  let changed = false;
  const pages = d.pages.map((p) => {
    let hit = false;
    const layers = p.layers.map((l) => {
      const a = l.kind === 'photo' && l.pairId ? lead.get(l.pairId) : undefined;
      if (!a || l.kind !== 'photo' || (l.colorMatch === a.colorMatch && (Object.keys(NO_TONE) as (keyof typeof NO_TONE)[]).every((k) => l.tone[k] === a.tone[k]))) return l;
      hit = changed = true;
      return { ...l, tone: { ...a.tone }, colorMatch: a.colorMatch };
    });
    return hit ? { ...p, layers } : p;
  });
  return changed ? { ...d, pages } : d;
}
/**
 * 写真の枠の大きさを変えたら、ペアの相手も同じ割合・同じ向きに変える（顔の大きさがそろったままになるように）。
 * old = 変える前の作品、now = 変えた後の作品、ids = 直接変えたもの
 */
export function followSize(old: Doc, now: Doc, ids: Set<string>): Doc {
  const was = new Map(old.pages.flatMap((p) => p.layers).map((l) => [l.id, l]));
  const moved = new Map<string, { a: PhotoLayer; b: PhotoLayer }>();
  for (const b of now.pages.flatMap((p) => p.layers)) {
    const a = was.get(b.id);
    if (ids.has(b.id) && b.kind === 'photo' && b.pairId && a?.kind === 'photo' && (a.w !== b.w || a.h !== b.h)) moved.set(b.pairId, { a, b });
  }
  if (!moved.size) return now;
  return {
    ...now,
    pages: now.pages.map((p) => ({
      ...p,
      layers: p.layers.map((l) => {
        const m = l.kind === 'photo' && l.pairId && !ids.has(l.id) && !l.locked ? moved.get(l.pairId) : undefined;
        const o = was.get(l.id);
        if (!m || l.kind !== 'photo' || o?.kind !== 'photo') return l;
        const kx = m.b.w / m.a.w, ky = m.b.h / m.a.h;
        const w = o.w * kx, hh = o.h * ky;
        const cx = o.x + o.w / 2 + ((m.b.x + m.b.w / 2 - m.a.x - m.a.w / 2) * o.w) / m.a.w;
        const cy = o.y + o.h / 2 + ((m.b.y + m.b.h / 2 - m.a.y - m.a.h / 2) * o.h) / m.a.h;
        return { ...l, w, h: hh, x: cx - w / 2, y: cy - hh / 2, radius: m.a.radius ? (o.radius * m.b.radius) / m.a.radius : l.radius };
      }),
    })),
  };
}
export const docToneUsed = (d: Doc) => d.pages.some((p) => p.layers.some(toneUsed));

/** テンプレートにするときに外すもの: 写真・自動で入れた施術名や費用・患者のフォルダ・明るさと色味・目元ぼかしの位置（元の写真の番号を含む） */
export function stripDoc(d: Doc): Doc {
  const { patientPath: _p, toneWarned: _t, ...rest } = structuredClone(d);
  return {
    ...rest,
    pages: rest.pages.map((p) => ({
      ...p,
      layers: p.layers.map((l) =>
        l.kind === 'photo' ? { ...l, shotId: null, adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 }, tone: { ...NO_TONE }, blurs: undefined }
          : l.kind === 'text' && l.auto ? fitText({ ...l, text: l.auto.blank }) : l,
      ),
    })),
  };
}
/** 今入っている写真を、同じ役目（術前・術後・単体）の順に新しいページへ入れる */
export function carryShots(from: Page[], to: Page[]): Page[] {
  const have = from.flatMap((p) => p.layers).filter((l): l is PhotoLayer => l.kind === 'photo' && !!l.shotId);
  return to.map((p) => ({
    ...p,
    layers: p.layers.map((l) => {
      if (l.kind !== 'photo' || l.shotId) return l;
      const i = have.findIndex((h) => h.role === l.role);
      return i < 0 ? l : { ...l, shotId: have.splice(i, 1)[0].shotId };
    }),
  }));
}
