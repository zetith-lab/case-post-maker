/**
 * 文字レイヤーの組みと描画（横書き・縦書き）。
 * 座標はレイヤーの箱の左上を原点にしたページのピクセル。
 *
 * - 横書きは幅 w、縦書きは高さ h で折り返す（句読点・閉じ括弧を行頭に、開き括弧を行末に置かない）。
 * - band は箱全体に 1 つ。文字は padding の分だけ内側に置き、箱の中で中央（横書きは上下、縦書きは左右）にそろえる。
 * - canvas には縦書きがないので、1 文字ずつ置く。長音・波線は向きを変え、括弧は横に倒し、句読点は右上に寄せる。
 */
import { FONTS } from '../finish';
import { roundRect } from '../render';
import type { TextLayer } from './types';

/** 書体の指定（FONTS の id でも CSS の書体名でもよい） */
export const fontCss = (font: string) => FONTS.find((f) => f.id === font)?.css ?? (font || FONTS[1].css);

/** 折り返しの 1 単位（英単語はまとめて 1 つ、日本語は 1 文字ずつ） */
interface Unit {
  t: string;
  /** 進む長さ（横書きは幅、縦書きは高さ）。文字の間隔を含む */
  adv: number;
  /** run = 横書き / up = 縦に立てる / rot = 右に倒す / tcy = 縦中横 */
  how: 'run' | 'up' | 'rot' | 'tcy';
  space?: boolean;
}

/** 描く命令。(x, y) は横書きの run なら文字の左端とベースライン、それ以外は文字の中心 */
interface Op {
  kind: 'text' | 'check' | 'dot';
  t: string;
  x: number;
  y: number;
  color: string;
  rot?: boolean;
  /** 倒したあと左右を返す（長音・波線。縦書き用の字形に合わせる） */
  flip?: boolean;
  sx?: number;
  /** 文字の中心 → ベースライン */
  base: number;
  /** この行の文字の大きさ（px） */
  size: number;
  center: boolean;
}

export interface TextLayout {
  /** 文字がぴったり入る大きさ（帯の余白を含む） */
  w: number;
  h: number;
  /** 折り返したあとの行数 */
  lines: number;
  ops: Op[];
}

const NO_START = new Set([...'、。，．・：；？！゛゜ヽヾゝゞ々ー）］｝」』】〕〉》’”〟～〜…‥)]}!?,.:;%％ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ']);
const NO_END = new Set([...'（［｛「『【〔〈《‘“〝([{￥¥$']);
/** 縦書きで右に倒す文字（括弧・罫線類） */
const ROT = new Set([...'（）［］｛｝「」『』【】〔〕〈〉《》“”‘’()[]{}<>＜＞—–―…‥-－−＝=：；:;|｜_＿~ー〜～']);
/** 倒したあと左右を返す文字 */
const FLIP = new Set([...'ー〜～~']);
/** 倒すときに、字の真ん中を行の真ん中にそろえる文字（書体によって高さが違う） */
const MID = new Set([...'—–―…‥-－−＝=ー〜～~：；:;']);
const PUNCT = new Set([...'、。，．']);
const SMALL = new Set([...'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ']);
/** 1 語としてまとめる文字（半角の英数記号とラテン文字） */
const WORD = /^[!-~À-ɏ]$/;

let mctx: CanvasRenderingContext2D | null = null;
function measurer(font: string) {
  mctx ??= document.createElement('canvas').getContext('2d')!;
  mctx.font = font;
  return mctx;
}

const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : null;
const chars = (s: string): string[] => (seg ? Array.from(seg.segment(s), (x) => x.segment) : [...s]);

/** 字の形の縦の中心 → ベースラインまでの長さ */
const inkBase = (m: TextMetrics) => (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;

function units(text: string, vertical: boolean, size: number, ls: number, g: CanvasRenderingContext2D): Unit[] {
  const out: Unit[] = [];
  const cs = chars(text);
  const wid = (t: string) => g.measureText(t).width;
  for (let i = 0; i < cs.length; ) {
    const c = cs[i];
    if (c === ' ' || c === '　' || c === '\t') {
      const t = c === '\t' ? ' ' : c;
      out.push({ t, adv: (c === '　' ? size : wid(' ')) + ls, how: vertical ? 'up' : 'run', space: true });
      i++;
      continue;
    }
    if (WORD.test(c)) {
      let j = i + 1;
      while (j < cs.length && WORD.test(cs[j])) j++;
      const run = cs.slice(i, j);
      const t = run.join('');
      i = j;
      if (!vertical) out.push({ t, adv: wid(t) + ls * run.length, how: 'run' });
      else if (run.length === 1) out.push(ROT.has(t) ? { t, adv: wid(t) + ls, how: 'rot' } : { t, adv: size + ls, how: 'up' });
      // 2 文字（6M・10・!? など）は 1 マスに横に並べる
      else if (run.length === 2 && /^([0-9A-Za-z]{2}|[!?]{2})$/.test(t)) out.push({ t, adv: size + ls, how: 'tcy' });
      else out.push({ t, adv: wid(t) + ls * run.length, how: 'rot' });
      continue;
    }
    if (!vertical) out.push({ t: c, adv: wid(c) + ls, how: 'run' });
    else if (ROT.has(c)) out.push({ t: c, adv: wid(c) + ls, how: 'rot' });
    else out.push({ t: c, adv: size + ls, how: 'up' });
    i++;
  }
  return out;
}

const mayBreak = (a: Unit, b: Unit) => {
  if (b.space) return false;
  if (a.space) return true;
  return !NO_START.has(chars(b.t)[0]) && !NO_END.has(chars(a.t).at(-1)!);
};
const sum = (l: Unit[]) => l.reduce((v, u) => v + u.adv, 0);
const trimEnd = (l: Unit[]) => {
  let n = l.length;
  while (n && l[n - 1].space) n--;
  return l.slice(0, n);
};

/** 1 段落を max に収まるように折り返す */
function wrap(src: Unit[], max: number, ls: number, g: CanvasRenderingContext2D): Unit[][] {
  // 1 行に入りきらない長い語は 1 文字ずつに分ける
  const us = src.flatMap((u) =>
    u.adv - ls > max && u.how !== 'tcy' && u.t.length > 1 ? chars(u.t).map((t) => ({ ...u, t, adv: g.measureText(t).width + ls })) : [u],
  );
  const lines: Unit[][] = [];
  let line: Unit[] = [];
  for (const u of us) {
    // 折り返した行の頭の空白は捨てる
    if (u.space && !line.length && lines.length) continue;
    if (!u.space && line.length && sum(line) + u.adv - ls > max + 0.01) {
      let k = line.length;
      while (k > 0 && !mayBreak(line[k - 1], line[k] ?? u)) k--;
      // 切ってよい所がなければ、その場で切る
      if (k === 0) k = line.length;
      const rest = line.slice(k);
      lines.push(trimEnd(line.slice(0, k)));
      line = rest;
    }
    line.push(u);
  }
  lines.push(trimEnd(line));
  return lines;
}

/** 文字の並びを決める */
export function layoutText(layer: TextLayer): TextLayout {
  const { vertical: v } = layer;
  const ls = layer.letterSpacing || 0;
  const pad = layer.band?.padding ?? 0;
  /** 行ごとに大きさが違うので、測る前に書体を合わせる */
  const at = (size: number) => measurer(`${layer.weight} ${size}px ${fontCss(layer.font)}`);
  const bullet = layer.bullet !== 'none';
  const rows: { us: Unit[]; first: boolean; last: boolean; color: string; size: number; indent: number; room: number }[] = [];
  layer.text.replace(/\r\n?/g, '\n').split('\n').forEach((p, i) => {
    const size = layer.size * (layer.lineSizes?.[i] ?? 1);
    const g = at(size);
    const indent = bullet ? size * 1.25 : 0;
    // 行の進む方向に使える長さ
    const room = Math.max(size, (v ? layer.h : layer.w) - pad * 2 - indent);
    const ls2 = wrap(units(p, v, size, ls, g), room, ls, g);
    ls2.forEach((us, j) => rows.push({ us, first: j === 0, last: j === ls2.length - 1, color: layer.lineColors?.[i] ?? layer.color, size, indent, room }));
  });

  const block = rows.reduce((n, r) => n + r.size * layer.lineHeight, 0);
  const along = Math.max(0, ...rows.map((r) => (r.us.length ? sum(r.us) - ls : 0) + r.indent)) + pad * 2;
  const across = block + pad * 2;
  // 帯があるときは箱の中央に、ないときは上（縦書きは右）から
  const slack = layer.band ? Math.max(0, ((v ? layer.w : layer.h) - across) / 2) : 0;

  const ops: Op[] = [];
  let from = pad + slack;
  rows.forEach((r) => {
    const { size, indent, room } = r;
    const g = at(size);
    const base = inkBase(g.measureText('国'));
    const lh = size * layer.lineHeight;
    const len = r.us.length ? sum(r.us) - ls : 0;
    const free = room - len;
    let p = pad + indent;
    let gap = 0;
    if (layer.align === 'center') p += free / 2;
    else if (layer.align === 'right') p += free;
    else if (layer.align === 'justify' && !r.last && r.us.length > 1 && free > 0) gap = free / (r.us.length - 1);
    // 行の中心（横書きは y、縦書きは x）
    const mid = from + lh / 2;
    from += lh;
    const cx = v ? layer.w - mid : 0;
    if (bullet && r.first && r.us.length) {
      const q = p - indent + size * 0.5;
      ops.push({ kind: layer.bullet === 'check' ? 'check' : 'dot', t: '', x: v ? cx : q, y: v ? q : mid, color: r.color, base: 0, center: true, size });
    }
    for (const u of r.us) {
      if (!u.space) {
        const n = chars(u.t);
        if (!v) {
          // 文字の間隔があるときだけ 1 文字ずつ（ないときは語ごとに描いて字詰めを保つ）
          if (ls && n.length > 1) {
            let x = p;
            for (const t of n) {
              ops.push({ kind: 'text', t, x, y: mid, color: r.color, base, center: false, size });
              x += g.measureText(t).width + ls;
            }
          } else ops.push({ kind: 'text', t: u.t, x: p, y: mid, color: r.color, base, center: false, size });
        } else if (u.how === 'up') {
          const s = PUNCT.has(u.t) ? 0.6 : SMALL.has(u.t) ? 0.1 : 0;
          ops.push({ kind: 'text', t: u.t, x: cx + s * size, y: p + size / 2 - s * size, color: r.color, base, center: true, size });
        } else if (u.how === 'tcy') {
          const w = g.measureText(u.t).width;
          ops.push({ kind: 'text', t: u.t, x: cx, y: p + size / 2, color: r.color, sx: Math.min(1, (size * 0.96) / w), base, center: true, size });
        } else {
          const parts = ls && n.length > 1 ? n : [u.t];
          let y = p;
          for (const t of parts) {
            const m = g.measureText(t);
            ops.push({ kind: 'text', t, x: cx, y: y + m.width / 2, color: r.color, rot: true, flip: FLIP.has(t), base: MID.has(t) ? inkBase(m) : base, center: true, size });
            y += m.width + ls;
          }
        }
      }
      p += u.adv + gap;
    }
  });
  return { w: Math.ceil(v ? across : along), h: Math.ceil(v ? along : across), lines: rows.length, ops };
}

/** 文字がぴったり入る箱の大きさ（横書きは今の幅、縦書きは今の高さで折り返したとき） */
export function measureText(layer: TextLayer): { w: number; h: number; lines: number } {
  const { w, h, lines } = layoutText(layer);
  return { w, h, lines };
}

/** 文字レイヤーを描く（原点は箱の左上） */
export function drawText(c: CanvasRenderingContext2D, layer: TextLayer) {
  const { band, stroke } = layer;
  const L = layoutText(layer);
  c.save();
  if (band) {
    // 帯だけを透かす。文字は濃いまま
    const a = c.globalAlpha;
    c.globalAlpha = a * (band.opacity ?? 1);
    c.fillStyle = band.color;
    roundRect(c, 0, 0, layer.w, layer.h, Math.max(0, band.radius));
    c.fill();
    c.globalAlpha = a;
  }
  c.textBaseline = 'alphabetic';
  c.lineJoin = 'round';
  c.lineCap = 'round';
  const draw = (o: Op, outline: boolean) => {
    const color = outline ? stroke!.color : o.color;
    c.fillStyle = color;
    c.strokeStyle = color;
    const { size } = o;
    c.save();
    c.font = `${layer.weight} ${size}px ${fontCss(layer.font)}`;
    c.translate(o.x, o.y);
    if (o.kind === 'check') {
      // ✓ は書体によって形が変わる（絵文字になる端末もある）ので線で描く
      c.lineWidth = size * 0.11 + (outline ? stroke!.width * 2 : 0);
      c.beginPath();
      c.moveTo(-size * 0.34, size * 0.04);
      c.lineTo(-size * 0.1, size * 0.28);
      c.lineTo(size * 0.34, -size * 0.26);
      c.stroke();
    } else if (o.kind === 'dot') {
      c.beginPath();
      c.arc(0, 0, size * 0.1 + (outline ? stroke!.width : 0), 0, Math.PI * 2);
      c.fill();
    } else {
      if (o.rot) c.rotate(Math.PI / 2);
      if (o.flip) c.scale(1, -1);
      if (o.sx) c.scale(o.sx, 1);
      c.textAlign = o.center ? 'center' : 'left';
      if (outline) {
        // 縁取りは字の外側に width だけ見えるように、倍の太さで描いてから字を重ねる
        c.lineWidth = stroke!.width * 2;
        c.strokeText(o.t, 0, o.base);
      } else c.fillText(o.t, 0, o.base);
    }
    c.restore();
  };
  if (stroke && stroke.width > 0) for (const o of L.ops) draw(o, true);
  for (const o of L.ops) draw(o, false);
  c.restore();
}
