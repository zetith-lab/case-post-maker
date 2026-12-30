/**
 * 作品（Doc）のページを canvas に描く。①・②・③ で共通。
 *
 * 写真欄は、今の比較ペア（src/render.ts）と同じ位置合わせ・色合わせ・背景・目元ぼかしを通す。
 * 写真の形は変えない（大きさ・傾き・位置だけ）。明るさ・色味（tone）は 0 以外のときだけかけ、前後ペアは同じ値にする。
 */
import { classify, type Angle, type Shot } from '../classify';
import type { Analysis } from '../detect';
import { FONTS, LOGO_SHAPES, ruleOf } from '../finish';
import { apply, colorPlan, mul, renderSide, roundRect, scaleOf, sideMatrix, type ColorXfer, type Mat, type Options, type PairState, type Side } from '../render';
import { BLUR_STRENGTH, blurEllipses } from './model';
import { drawPen, penLine, penOver } from './pen';
import { drawText } from './text';
import type { ImageLayer, Layer, LogoLayer, Page, PenLayer, PhotoLayer, PhotoSource, RenderCtx, RenderOptions, ShapeLayer, Tone } from './types';

/* ---------- types.ts にないもの（足すときは統括に相談。ここでは「あれば使う」） ---------- */

/** 角度を手で直した写真は、その角度を渡すと今の画面と同じ置き方になる（なければ解析から分類する） */
export type PhotoSourceEx = PhotoSource & { angle?: Angle };
/** ロゴの色（同梱のロゴは白い PNG。なければそのまま） */
export type LogoLayerEx = LogoLayer & { color?: string };
/** pages: 前後の写真欄が別々のページにあるとき（1 枚ずつの書き出し）に、相手を探す範囲 */
export type RenderOptionsEx = RenderOptions & { pages?: Page[] };

const LABEL_BAND = 'rgba(20,24,28,.72)';

/* ---------- 写真欄 ---------- */

function newCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

/** 解析がない写真（顔のない写真など）の代わりの値。位置合わせは「欄いっぱい」になる */
const blankCache = new WeakMap<HTMLCanvasElement, Analysis>();
function analysisOf(s: PhotoSource): Analysis {
  if (s.analysis) return s.analysis;
  let a = blankCache.get(s.photo);
  if (!a) {
    const w = s.photo.width, h = s.photo.height;
    const none = new Uint8ClampedArray(0);
    a = {
      w, h, faceFound: false, top: 0, chin: h, cx: w / 2, faceW: 0, eyes: [], needsCheck: true,
      mask: none, conf: none, maskW: 0, maskH: 0, blackPoint: 0, yaw: 0, pitch: 0, poseSource: 'none',
      box: { x: 0, y: 0, w, h }, headW: w, lm: null, kp: [], skin: { L: 0, a: 0, b: 0, sL: 1, sa: 1, sb: 1, n: 0 },
    };
    blankCache.set(s.photo, a);
  }
  return a;
}

/** 前後ペアの相手（同じページ優先。なければ pages の中） */
export function mateOf(layer: PhotoLayer, page: Page, pages?: Page[]): PhotoLayer | null {
  if (!layer.pairId || layer.role === 'single') return null;
  const want = layer.role === 'before' ? 'after' : 'before';
  for (const p of [page, ...(pages ?? [])]) {
    const m = p.layers.find((l): l is PhotoLayer => l.kind === 'photo' && l.pairId === layer.pairId && l.role === want);
    if (m) return m;
  }
  return null;
}

interface Placed {
  side: Side;
  M: Mat;
  xfer: ColorXfer | null;
  tone: Tone;
  /** 解析のない写真（顔がないので、写真そのままを欄いっぱいに置く） */
  plain: boolean;
}

function place(layer: PhotoLayer, page: Page, ctx: RenderCtx, opt: RenderOptionsEx): Placed | null {
  const src = layer.shotId ? (ctx.photo(layer.shotId) as PhotoSourceEx | undefined) : undefined;
  if (!src) return null;
  const mateLayer = mateOf(layer, page, opt.pages);
  const mate = mateLayer?.shotId ? (ctx.photo(mateLayer.shotId) as PhotoSourceEx | undefined) ?? null : null;
  const angleOf = (s: PhotoSourceEx): Angle => s.angle ?? (s.analysis?.faceFound ? classify(s.analysis) : layer.angleHint ?? 'front');
  const side = (s: PhotoSourceEx, l: PhotoLayer): Side => {
    const a = analysisOf(s);
    const shot = { photo: s.photo, full: opt.final ? s.full : undefined, a, angle: angleOf(s) } as Shot;
    return { shot, adj: { lr: l.adjust, tb: l.adjust }, blurs: blurEllipses(l, a) };
  };
  const me = side(src, layer);
  const other = mate && mateLayer ? side(mate, mateLayer) : null;
  const isAfter = !!other && layer.role === 'after';
  const before = isAfter ? other : me;
  const after = isAfter ? me : other ?? me;
  // 置き方の角度は術前の写真のもの（今の比較ペアと同じ）
  const pair: PairState = { angle: before.shot.angle, before, after, part: layer.part };
  const M = sideMatrix(pair, isAfter ? 'after' : 'before', ruleOf(layer.w, layer.h), layer.w, layer.h);
  const plan = other ? colorPlan(before.shot.a, after.shot.a, layer.colorMatch) : null;
  return {
    side: me,
    M,
    xfer: plan ? (isAfter ? plan.after : plan.before) : null,
    // 前後ペアは必ず同じ値（術前の値を両方に使う）
    tone: isAfter && mateLayer ? mateLayer.tone : layer.tone,
    plain: !src.analysis,
  };
}

/** 写真（解析の座標）→ 写真欄（左上が原点・ページのピクセル）の変換。写真がなければ null */
export function photoMatrix(layer: PhotoLayer, page: Page, ctx: RenderCtx, opt: RenderOptionsEx = {}): Mat | null {
  return place(layer, page, ctx, opt)?.M ?? null;
}

const hasTone = (t: Tone | undefined): t is Tone => !!t && !!(t.brightness || t.contrast || t.saturation || t.warmth);

/** 明るさ・色味。真っ黒と真っ白は動かさない（黒い背景が灰色に浮かない） */
function applyTone(cell: HTMLCanvasElement, t: Tone) {
  const n = (v: number) => Math.min(1, Math.max(-1, (v || 0) / 100));
  const gamma = Math.pow(2, -n(t.brightness));
  const con = n(t.contrast) * 0.9, sat = 1 + n(t.saturation), warm = n(t.warmth) * 0.15;
  const lut = (gain: number) =>
    Float32Array.from({ length: 256 }, (_, i) => {
      const v = Math.pow(i / 255, gamma);
      return 255 * gain * (v + con * v * (1 - v) * (2 * v - 1));
    });
  const R = lut(1 + warm), G = lut(1), B = lut(1 - warm);
  const c = cell.getContext('2d', { willReadFrequently: true })!;
  const img = c.getImageData(0, 0, cell.width, cell.height);
  const d = img.data; // Uint8ClampedArray なので 0〜255 に収まる
  for (let i = 0; i < d.length; i += 4) {
    const r = R[d[i]], g = G[d[i + 1]], b = B[d[i + 2]];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    d[i] = l + (r - l) * sat;
    d[i + 1] = l + (g - l) * sat;
    d[i + 2] = l + (b - l) * sat;
  }
  c.putImageData(img, 0, 0);
}

// 写真欄の 1 画素ずつの処理は重いので、同じ条件の絵は使い回す（文字を動かすだけのときに写真を描き直さない）
const CELL_MAX = 24;
const cells = new Map<string, HTMLCanvasElement>();
const ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (o: object | null | undefined) => {
  if (!o) return 0;
  let n = ids.get(o);
  if (!n) ids.set(o, (n = nextId++));
  return n;
};

function plainCell(side: Side, M: Mat, w: number, h: number) {
  const cell = newCanvas(w, h);
  const c = cell.getContext('2d', { willReadFrequently: true })!;
  const src = side.shot.full ?? side.shot.photo;
  const f = side.shot.a.w / src.width;
  c.imageSmoothingQuality = 'high';
  c.setTransform(M[0] * f, M[1] * f, M[2] * f, M[3] * f, M[4], M[5]);
  c.drawImage(src, 0, 0);
  c.resetTransform();
  return cell;
}

/**
 * 解析のない写真にも、手で置いた目元ぼかしをかける。
 * 描き終わった絵をそのまま renderSide に通し、ぼかした所だけを写し取る（ほかの画素は変えない）
 */
function blurPlain(cell: HTMLCanvasElement, side: Side, M: Mat, opt: Options) {
  const s = scaleOf(M);
  const eyes = side.blurs.map((e) => {
    const p = apply(M, e.cx, e.cy);
    return { cx: p.x, cy: p.y, rx: e.rx * s, ry: e.ry * s };
  });
  const shot = { ...side.shot, photo: cell, full: undefined, a: { ...side.shot.a, w: cell.width, h: cell.height } } as Shot;
  const out = renderSide({ ...side, shot, blurs: eyes }, [1, 0, 0, 1, 0, 0], cell.width, cell.height, null, { ...opt, blackBg: false }, '', 'lr');
  const c = cell.getContext('2d')!;
  c.save();
  c.beginPath();
  for (const e of eyes) {
    c.moveTo(e.cx + e.rx, e.cy);
    c.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
  }
  c.clip();
  c.drawImage(out, 0, 0);
  c.restore();
}

function photoCell(p: Placed, layer: PhotoLayer, k: number, final: boolean): HTMLCanvasElement {
  const cw = Math.max(1, Math.round(layer.w * k)), ch = Math.max(1, Math.round(layer.h * k));
  const a = p.side.shot.a;
  const tone = hasTone(p.tone) ? p.tone : null;
  const black = a.maskW ? Math.min(100, Math.max(0, layer.blackBg)) : 0;
  const clear = !!layer.clear && a.maskW > 0;
  const strength = layer.blurStrength ?? BLUR_STRENGTH;
  const key = JSON.stringify([
    idOf(p.side.shot.full ?? p.side.shot.photo), idOf(a), p.M, cw, ch, p.xfer, black, clear, layer.blurEyes && [p.side.blurs, strength], tone,
  ]);
  const hit = cells.get(key);
  if (hit) {
    cells.delete(key);
    cells.set(key, hit);
    return hit;
  }
  const opt: Options = {
    blurOn: layer.blurEyes,
    blurStrength: strength,
    blurSize: 1,
    blackBg: black > 0 && !clear,
    transparent: clear,
    blackLevel: black / 100,
    colorMatch: layer.colorMatch,
    labels: false,
    afterLabel: '',
  };
  // 顔のない写真（イラスト・風景など）は、下端を黒になじませる処理などを通さず、そのまま置く
  const cell = p.plain ? plainCell(p.side, mul([k, 0, 0, k, 0, 0], p.M), cw, ch) : renderSide(p.side, mul([k, 0, 0, k, 0, 0], p.M), cw, ch, p.xfer, opt, '', ruleOf(layer.w, layer.h));
  if (p.plain && layer.blurEyes && p.side.blurs.length) blurPlain(cell, p.side, mul([k, 0, 0, k, 0, 0], p.M), opt);
  if (tone) applyTone(cell, tone);
  if (!final) {
    cells.set(key, cell);
    if (cells.size > CELL_MAX) cells.delete(cells.keys().next().value!);
  }
  return cell;
}

/** 使い回しの絵を捨てる（患者を切り替えたときなど） */
export const clearRenderCache = () => cells.clear();

/** 写真の上の表記。調整の画面でも同じものを描く（原点は写真欄の左上） */
export function drawLabel(c: CanvasRenderingContext2D, layer: Pick<PhotoLayer, 'label' | 'w' | 'h'>, page: Pick<Page, 'w' | 'h'>) {
  const lb = layer.label;
  if (!lb || !lb.text.trim()) return;
  const { w, h } = layer;
  // 大きさと余白の丸め方は今の表記（render.ts）と同じにする
  let fs = Math.max(8, Math.round((Math.min(page.w, page.h) * lb.size) / 100));
  const setFont = () => (c.font = `${fs}px ${FONTS[0].css}`);
  setFont();
  // 欄からはみ出す長い表記は縮める
  const room = w - fs * (lb.style === 'box' ? 2.8 : 1.2);
  const tw0 = c.measureText(lb.text).width;
  if (tw0 > room && room > 0) (fs = Math.max(6, (fs * room) / tw0)), setFont();
  const tw = c.measureText(lb.text).width;
  const pad = Math.round(fs * 0.6);
  const top = lb.pos.startsWith('t');
  const side = lb.pos[1] as 'l' | 'r' | 'c';
  const at = (bw: number, m: number) => (side === 'l' ? m : side === 'r' ? w - m - bw : (w - bw) / 2);
  c.save();
  c.textAlign = 'left';
  if (lb.style === 'corner') {
    c.textBaseline = 'alphabetic';
    // 影の大きさは変換の影響を受けないので、今の倍率をかける
    const t = c.getTransform();
    c.shadowColor = 'rgba(0,0,0,.6)';
    c.shadowBlur = fs * 0.3 * Math.hypot(t.a, t.b);
    c.fillStyle = lb.color;
    c.fillText(lb.text, at(tw, pad), top ? pad + fs : h - pad);
  } else {
    const bh = fs * (lb.style === 'band' ? 1.8 : 1.7);
    const bw = lb.style === 'band' ? w : tw + fs * 1.6;
    const bx = lb.style === 'band' ? 0 : at(bw, pad);
    const m = lb.style === 'band' ? 0 : pad;
    const by = top ? m : h - m - bh;
    c.fillStyle = lb.bandColor ?? LABEL_BAND;
    if (lb.style === 'band') c.fillRect(bx, by, bw, bh);
    else {
      roundRect(c, bx, by, bw, bh, fs * 0.2);
      c.fill();
    }
    const mt = c.measureText(/[^\x00-\x7f]/.test(lb.text) ? '国' : 'H');
    c.fillStyle = lb.color;
    c.fillText(lb.text, lb.style === 'band' ? at(tw, pad) : bx + fs * 0.8, by + bh / 2 + (mt.actualBoundingBoxAscent - mt.actualBoundingBoxDescent) / 2);
  }
  c.restore();
}

/** 枠線（箱の内側に描く） */
function drawBorder(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, b: { width: number; color: string } | null) {
  if (!b || b.width <= 0) return;
  const v = b.width;
  c.strokeStyle = b.color;
  c.lineWidth = v;
  if (r > 0) {
    roundRect(c, x + v / 2, y + v / 2, w - v, h - v, Math.max(0, r - v / 2));
    c.stroke();
  } else c.strokeRect(x + v / 2, y + v / 2, w - v, h - v);
}

/** 中身のない欄（画面だけ。書き出しには出さない） */
function drawEmpty(c: CanvasRenderingContext2D, w: number, h: number, text: string) {
  c.fillStyle = '#e6e8ea';
  c.fillRect(0, 0, w, h);
  const fs = Math.min(w * 0.09, h * 0.16, 40);
  c.fillStyle = '#7b838b';
  c.font = `500 ${fs}px ${FONTS[1].css}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, w / 2, h / 2, w * 0.9);
}

function drawPhoto(c: CanvasRenderingContext2D, layer: PhotoLayer, page: Page, ctx: RenderCtx, opt: RenderOptionsEx) {
  const { w, h } = layer;
  const p = place(layer, page, ctx, opt);
  if (!p && opt.final) return;
  const t = c.getTransform();
  c.save();
  if (layer.radius > 0) {
    roundRect(c, 0, 0, w, h, layer.radius);
    c.clip();
  }
  if (p) c.drawImage(photoCell(p, layer, Math.hypot(t.a, t.b), !!opt.final), 0, 0, w, h);
  else drawEmpty(c, w, h, layer.shotId ? '写真がありません' : '写真を入れる');
  drawLabel(c, layer, page);
  c.restore();
  drawBorder(c, 0, 0, w, h, layer.radius, layer.border);
}

/* ---------- 図形・画像・ロゴ ---------- */

function drawShape(c: CanvasRenderingContext2D, s: ShapeLayer) {
  const { w, h } = s;
  const sw = s.stroke && s.stroke.width > 0 ? s.stroke.width : 0;
  if (s.shape === 'rect' || s.shape === 'ellipse' || s.shape === 'triangle') {
    // 線は箱の内側に収める
    const i = sw / 2;
    if (s.shape === 'rect') roundRect(c, i, i, Math.max(0, w - sw), Math.max(0, h - sw), Math.max(0, s.radius - i));
    else if (s.shape === 'triangle') {
      c.beginPath();
      c.moveTo(w / 2, sw);
      c.lineTo(w - sw, h - i);
      c.lineTo(sw, h - i);
      c.closePath();
      c.lineJoin = 'round';
    } else {
      c.beginPath();
      c.ellipse(w / 2, h / 2, Math.max(0, w / 2 - i), Math.max(0, h / 2 - i), 0, 0, Math.PI * 2);
    }
    if (s.fill) {
      c.fillStyle = s.fill;
      c.fill();
    }
    if (sw) {
      c.strokeStyle = s.stroke!.color;
      c.lineWidth = sw;
      c.stroke();
    }
    return;
  }
  // 線だけの図形。線の指定がなければ塗りの色で描く
  const color = (sw ? s.stroke!.color : s.fill) ?? null;
  if (!color) return;
  c.strokeStyle = color;
  c.fillStyle = color;
  if (s.shape === 'chevron') {
    const lw = sw || Math.max(1, Math.min(w, h) * 0.16);
    c.lineWidth = lw;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const i = lw / 2;
    c.beginPath();
    c.moveTo(i, i);
    c.lineTo(w - i, h / 2);
    c.lineTo(i, h - i);
    c.stroke();
    return;
  }
  const lw = sw || 4;
  const y = h / 2;
  c.lineWidth = lw;
  const head = s.shape === 'arrow' ? Math.min(w * 0.6, Math.max(12, lw * 4)) : 0;
  c.beginPath();
  c.moveTo(0, y);
  c.lineTo(Math.max(0, w - head * 0.9), y);
  c.stroke();
  if (head) {
    c.beginPath();
    c.moveTo(w, y);
    c.lineTo(w - head, y - head * 0.5);
    c.lineTo(w - head, y + head * 0.5);
    c.closePath();
    c.fill();
  }
}

type Pic = HTMLImageElement | HTMLCanvasElement;
const picSize = (p: Pic) => ('naturalWidth' in p ? { w: p.naturalWidth, h: p.naturalHeight } : { w: p.width, h: p.height });

/** 縦横比を保って箱に入れる。戻り値は実際に描いた範囲 */
function drawFit(c: CanvasRenderingContext2D, p: Pic, w: number, h: number, fit: 'cover' | 'contain') {
  const s = picSize(p);
  if (!s.w || !s.h) return { x: 0, y: 0, w, h };
  const k = Math[fit === 'cover' ? 'max' : 'min'](w / s.w, h / s.h);
  const r = { x: (w - s.w * k) / 2, y: (h - s.h * k) / 2, w: s.w * k, h: s.h * k };
  c.drawImage(p, r.x, r.y, r.w, r.h);
  return r;
}

function drawImageLayer(c: CanvasRenderingContext2D, l: ImageLayer, ctx: RenderCtx, opt: RenderOptions) {
  const { w, h } = l;
  const img = ctx.image(l.src);
  if (!img && opt.final) return;
  const body = (fit: 'cover' | 'contain') => (img ? drawFit(c, img, w, h, fit) : (drawEmpty(c, w, h, '画像がありません'), { x: 0, y: 0, w, h }));
  if (l.clip === 'none') {
    const r = body('contain');
    drawBorder(c, r.x, r.y, r.w, r.h, 0, l.border);
    return;
  }
  const ell = (i: number) => {
    c.beginPath();
    c.ellipse(w / 2, h / 2, Math.max(0, w / 2 - i), Math.max(0, h / 2 - i), 0, 0, Math.PI * 2);
  };
  const r = l.clip === 'rounded' ? l.radius : 0;
  c.save();
  if (l.clip === 'circle') ell(0);
  else roundRect(c, 0, 0, w, h, r);
  c.clip();
  body('cover');
  c.restore();
  if (l.clip !== 'circle') drawBorder(c, 0, 0, w, h, r, l.border);
  else if (l.border && l.border.width > 0) {
    c.strokeStyle = l.border.color;
    c.lineWidth = l.border.width;
    ell(l.border.width / 2);
    c.stroke();
  }
}

const tints = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>();
function tinted(img: HTMLImageElement, color: string) {
  let m = tints.get(img);
  if (!m) tints.set(img, (m = new Map()));
  let t = m.get(color);
  if (!t) {
    t = newCanvas(img.naturalWidth, img.naturalHeight);
    const g = t.getContext('2d')!;
    g.drawImage(img, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, t.width, t.height);
    m.set(color, t);
  }
  return t;
}

function drawLogo(c: CanvasRenderingContext2D, l: LogoLayerEx, ctx: RenderCtx) {
  const img = ctx.logo(l.logoId);
  if (!img || !img.naturalWidth) return;
  const tint = LOGO_SHAPES.find((s) => s.id === l.logoId)?.tint ?? true;
  drawFit(c, l.color && tint ? tinted(img, l.color) : img, l.w, l.h, 'contain');
}

/* ---------- レイヤー・ページ ---------- */

function drawBody(c: CanvasRenderingContext2D, layer: Layer, page: Page, ctx: RenderCtx, opt: RenderOptionsEx) {
  c.save();
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  if (layer.rot) {
    c.translate(layer.x + layer.w / 2, layer.y + layer.h / 2);
    c.rotate((layer.rot * Math.PI) / 180);
    c.translate(-layer.w / 2, -layer.h / 2);
  } else c.translate(layer.x, layer.y);
  switch (layer.kind) {
    case 'photo': drawPhoto(c, layer, page, ctx, opt); break;
    case 'text': drawText(c, layer); break;
    case 'shape': drawShape(c, layer); break;
    case 'image': drawImageLayer(c, layer, ctx, opt); break;
    case 'logo': drawLogo(c, layer, ctx); break;
    case 'pen': drawPen(c, layer); break;
  }
  c.restore();
}

/** 手描きの線（端の形も含む）が入る範囲。紙の外は切り取る */
function penArea(l: PenLayer, t: DOMMatrix, cv: HTMLCanvasElement) {
  const m = penOver(l);
  const box = penLine(l).reduce((b, p) => ({ x0: Math.min(b.x0, p.x), y0: Math.min(b.y0, p.y), x1: Math.max(b.x1, p.x), y1: Math.max(b.y1, p.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const a = (l.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const P = [[box.x0 - m, box.y0 - m], [box.x1 + m, box.y0 - m], [box.x0 - m, box.y1 + m], [box.x1 + m, box.y1 + m]].map(([x, y]) => {
    const dx = x - l.w / 2, dy = y - l.h / 2;
    return new DOMPoint(l.x + l.w / 2 + dx * cos - dy * sin, l.y + l.h / 2 + dx * sin + dy * cos).matrixTransform(t);
  });
  const x = Math.max(0, Math.floor(Math.min(...P.map((p) => p.x)))), y = Math.max(0, Math.floor(Math.min(...P.map((p) => p.y))));
  return { x, y, w: Math.min(cv.width, Math.ceil(Math.max(...P.map((p) => p.x)))) - x, h: Math.min(cv.height, Math.ceil(Math.max(...P.map((p) => p.y)))) - y };
}

/**
 * レイヤー 1 枚を描く。c はページの座標になるように変換しておくこと（縮小して描くなら先に c.scale(k, k)）。
 * 写真の細かさは c の今の倍率から決まる。
 */
export function renderLayer(c: CanvasRenderingContext2D, layer: Layer, page: Page, ctx: RenderCtx, opt: RenderOptionsEx = {}): void {
  if (layer.hidden || layer.opacity <= 0 || layer.w <= 0 || layer.h <= 0) return;
  if (layer.opacity >= 1) return drawBody(c, layer, page, ctx, opt);
  // 半透明は、いったん別の紙に描いてから重ねる（帯と文字などの重なりが透けて見えないように）
  const t = c.getTransform();
  // 手描きの線は何本も重なるので、線のある範囲だけの紙にする（それ以外はページ全体）
  const r = layer.kind === 'pen' ? penArea(layer, t, c.canvas) : { x: 0, y: 0, w: c.canvas.width, h: c.canvas.height };
  if (r.w <= 0 || r.h <= 0) return;
  const tmp = newCanvas(r.w, r.h);
  const g = tmp.getContext('2d')!;
  g.setTransform(new DOMMatrix([t.a, t.b, t.c, t.d, t.e - r.x, t.f - r.y]));
  drawBody(g, layer, page, ctx, opt);
  c.save();
  c.resetTransform();
  c.globalAlpha *= layer.opacity;
  c.drawImage(tmp, r.x, r.y);
  c.restore();
}

/** ページ 1 枚を描く */
export function renderPage(page: Page, ctx: RenderCtx, opt: RenderOptionsEx = {}): HTMLCanvasElement {
  const k = opt.scale ?? 1;
  const out = newCanvas(Math.round(page.w * k), Math.round(page.h * k));
  const c = out.getContext('2d')!;
  if (page.bg) {
    c.fillStyle = page.bg;
    c.fillRect(0, 0, out.width, out.height);
  }
  c.scale(k, k);
  if (page.bgImage) {
    const img = ctx.image(page.bgImage.src);
    if (img) {
      c.imageSmoothingQuality = 'high';
      drawFit(c, img, page.w, page.h, page.bgImage.fit);
    }
  }
  for (const l of page.layers) renderLayer(c, l, page, ctx, opt);
  return out;
}
