/**
 * 仮の描画と、仮の作品の操作（本物は src/doc/render.ts・src/doc/model.ts）。
 * 画面を動かして確かめるための最小限。目元ぼかし・黒い背景・色合わせ・顔の位置合わせは描かない。
 * ここを使うのは deps.ts だけ。本物につないだら、このファイルは消してよい。
 */
import { DOC_VERSION, NO_TONE } from '../doc/types';
import type {
  Doc, Layer, LayerBase, LayerKind, Page, PhotoLayer, RenderCtx, RenderOptions, ShapeLayer, TextLayer, ImageLayer, LogoLayer,
} from '../doc/types';

/* ---------- 作品の操作 ---------- */
const id = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function newPage(w = 1080, h = 1350): Page {
  return { id: id(), w, h, bg: '#ffffff', bgImage: null, layers: [] };
}
export function newDoc(page: Page = newPage()): Doc {
  const now = new Date().toISOString();
  return { v: DOC_VERSION, id: id(), name: '', pages: [page], from: { mode: 'manual' }, createdAt: now, updatedAt: now };
}

type ByKind = { photo: PhotoLayer; text: TextLayer; shape: ShapeLayer; image: ImageLayer; logo: LogoLayer };
export function newLayer<K extends LayerKind>(kind: K, over: Partial<ByKind[K]> = {}): ByKind[K] {
  const base: Omit<LayerBase, 'kind'> = { id: id(), x: 100, y: 100, w: 400, h: 400, rot: 0, opacity: 1 };
  const all: { [P in LayerKind]: ByKind[P] } = {
    photo: {
      ...base, kind: 'photo', w: 500, h: 625, shotId: null, role: 'single', adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 }, blurEyes: false,
      blackBg: 0, colorMatch: 0, tone: { ...NO_TONE }, label: null, radius: 0, border: null,
    },
    text: {
      ...base, kind: 'text', w: 600, h: 90, text: '文字', font: '"Helvetica Neue", "Hiragino Sans", sans-serif', size: 56, color: '#111111',
      weight: 500, align: 'left', vertical: false, lineHeight: 1.4, letterSpacing: 0, band: null, bullet: 'none', stroke: null,
    },
    shape: { ...base, kind: 'shape', shape: 'rect', fill: '#e5b567', stroke: null, radius: 0 },
    image: { ...base, kind: 'image', src: '', clip: 'none', radius: 24, border: null },
    logo: { ...base, kind: 'logo', logoId: 'yoko' },
  };
  return { ...all[kind], ...over, kind, id: id() } as ByKind[K];
}

/* ---------- 描画 ---------- */
export function renderPage(page: Page, ctx: RenderCtx, opt: RenderOptions & { pages?: Page[] } = {}): HTMLCanvasElement {
  const s = opt.scale ?? 1;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(page.w * s));
  cv.height = Math.max(1, Math.round(page.h * s));
  const c = cv.getContext('2d')!;
  c.scale(cv.width / page.w, cv.height / page.h);
  if (page.bg) {
    c.fillStyle = page.bg;
    c.fillRect(0, 0, page.w, page.h);
  }
  const bg = page.bgImage && ctx.image(page.bgImage.src);
  if (bg && page.bgImage) fit(c, bg, 0, 0, page.w, page.h, page.bgImage.fit);
  for (const l of page.layers) if (!l.hidden) renderLayer(c, l, page, ctx);
  return cv;
}

function fit(c: CanvasRenderingContext2D, img: HTMLImageElement | HTMLCanvasElement, x: number, y: number, w: number, h: number, how: 'cover' | 'contain') {
  const iw = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const ih = 'naturalHeight' in img ? img.naturalHeight : img.height;
  if (!iw || !ih) return;
  const k = how === 'cover' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih);
  c.drawImage(img, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k);
}

export function renderLayer(c: CanvasRenderingContext2D, l: Layer, page: Page, ctx: RenderCtx) {
  c.save();
  c.globalAlpha *= l.opacity;
  c.translate(l.x + l.w / 2, l.y + l.h / 2);
  c.rotate((l.rot * Math.PI) / 180);
  c.translate(-l.w / 2, -l.h / 2);
  if (l.kind === 'photo') photo(c, l, page, ctx);
  else if (l.kind === 'text') text(c, l);
  else if (l.kind === 'shape') shape(c, l);
  else if (l.kind === 'image') {
    const img = ctx.image(l.src);
    c.save();
    c.beginPath();
    if (l.clip === 'circle') c.ellipse(l.w / 2, l.h / 2, l.w / 2, l.h / 2, 0, 0, Math.PI * 2);
    else c.roundRect(0, 0, l.w, l.h, l.clip === 'rounded' ? l.radius : 0);
    if (l.border) {
      c.lineWidth = l.border.width * 2;
      c.strokeStyle = l.border.color;
    }
    const path = l.border;
    c.save();
    c.clip();
    if (img) fit(c, img, 0, 0, l.w, l.h, l.clip === 'none' ? 'contain' : 'cover');
    if (path) c.stroke();
    c.restore();
    c.restore();
  } else {
    const img = ctx.logo(l.logoId);
    const color = (l as LogoLayer & { color?: string }).color;
    if (img && color && l.logoId !== 'brand') {
      const t = document.createElement('canvas');
      t.width = img.naturalWidth;
      t.height = img.naturalHeight;
      const g = t.getContext('2d')!;
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = color;
      g.fillRect(0, 0, t.width, t.height);
      fit(c, t, 0, 0, l.w, l.h, 'contain');
    } else if (img) fit(c, img, 0, 0, l.w, l.h, 'contain');
  }
  c.restore();
}

function photo(c: CanvasRenderingContext2D, l: PhotoLayer, page: Page, ctx: RenderCtx) {
  const src = l.shotId ? ctx.photo(l.shotId) : undefined;
  c.save();
  c.beginPath();
  c.roundRect(0, 0, l.w, l.h, l.radius);
  c.clip();
  if (!src) {
    c.fillStyle = '#c9ccd2';
    c.fillRect(0, 0, l.w, l.h);
    c.fillStyle = '#5c6069';
    c.font = `500 ${Math.min(l.w, l.h) * 0.09}px sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('写真を選ぶ', l.w / 2, l.h / 2);
  } else {
    const t = l.tone;
    c.filter = `brightness(${1 + t.brightness / 200}) contrast(${1 + t.contrast / 200}) saturate(${1 + t.saturation / 100}) sepia(${Math.max(0, t.warmth) / 300})`;
    c.save();
    c.translate(l.w * (0.5 + l.adjust.dx), l.h * (0.5 + l.adjust.dy));
    c.rotate((l.adjust.rot * Math.PI) / 180);
    c.scale(l.adjust.zoom, l.adjust.zoom);
    fit(c, src.photo, -l.w / 2, -l.h / 2, l.w, l.h, 'cover');
    c.restore();
    c.filter = 'none';
  }
  if (l.border) {
    c.beginPath();
    c.roundRect(0, 0, l.w, l.h, l.radius);
    c.lineWidth = l.border.width * 2;
    c.strokeStyle = l.border.color;
    c.stroke();
  }
  if (l.label?.text) {
    const px = (Math.min(page.w, page.h) * l.label.size) / 100;
    const [v, hz] = l.label.pos.split('');
    c.font = `700 ${px}px "Helvetica Neue", sans-serif`;
    const w = c.measureText(l.label.text).width;
    const m = px * 0.6;
    const x = hz === 'l' ? m : hz === 'r' ? l.w - m - w : (l.w - w) / 2;
    const y = v === 't' ? m : l.h - m - px;
    if (l.label.style !== 'corner') {
      c.fillStyle = l.label.bandColor ?? 'rgba(20,24,28,.72)';
      if (l.label.style === 'band') c.fillRect(0, y - m, l.w, px + m * 2);
      else c.fillRect(x - px * 0.4, y - px * 0.25, w + px * 0.8, px * 1.5);
    }
    c.fillStyle = l.label.color;
    c.textAlign = 'left';
    c.textBaseline = 'top';
    c.fillText(l.label.text, x, y);
  }
  c.restore();
}

const mc = document.createElement('canvas').getContext('2d')!;
const fontOf = (l: TextLayer) => `${l.weight} ${l.size}px ${l.font}`;
const mark = (l: TextLayer) => (l.bullet === 'check' ? '✓' : l.bullet === 'dot' ? '・' : '');
/** 行に分ける（src = 元の行番号） */
function wrap(l: TextLayer) {
  mc.font = fontOf(l);
  const pad = l.band?.padding ?? 0;
  const gut = l.bullet === 'none' ? 0 : l.size * 1.2;
  const room = (l.vertical ? l.h : l.w) - pad * 2 - gut;
  const cw = (ch: string) => (l.vertical ? l.size : mc.measureText(ch).width) + l.letterSpacing;
  const out: { t: string; src: number; first: boolean; w: number }[] = [];
  l.text.split('\n').forEach((line, src) => {
    let t = '', w = 0, first = true;
    for (const ch of line) {
      if (t && w + cw(ch) > room + 0.5) {
        out.push({ t, src, first, w });
        t = '';
        w = 0;
        first = false;
      }
      t += ch;
      w += cw(ch);
    }
    out.push({ t, src, first, w });
  });
  return { out, pad, gut, room };
}
export function measureText(l: TextLayer): { w: number; h: number } {
  const { out, pad, gut } = wrap(l);
  const across = out.length * l.size * l.lineHeight + pad * 2;
  const along = Math.max(...out.map((o) => o.w)) + gut + pad * 2;
  return l.vertical ? { w: across, h: along } : { w: along, h: across };
}
function text(c: CanvasRenderingContext2D, l: TextLayer) {
  const { out, pad, gut, room } = wrap(l);
  if (l.band) {
    c.fillStyle = l.band.color;
    c.beginPath();
    c.roundRect(0, 0, l.w, l.h, l.band.radius);
    c.fill();
  }
  c.font = fontOf(l);
  c.textBaseline = 'middle';
  const put = (t: string, x: number, y: number) => {
    if (l.stroke?.width) {
      c.lineWidth = l.stroke.width * 2;
      c.lineJoin = 'round';
      c.strokeStyle = l.stroke.color;
      c.strokeText(t, x, y);
    }
    c.fillText(t, x, y);
  };
  const lh = l.size * l.lineHeight;
  out.forEach((o, i) => {
    c.fillStyle = l.lineColors?.[o.src] ?? l.color;
    const free = room - o.w;
    const off = l.align === 'center' ? free / 2 : l.align === 'right' ? free : 0;
    if (l.vertical) {
      c.textAlign = 'center';
      const x = l.w - pad - lh * (i + 0.5);
      if (o.first && mark(l)) put(mark(l), x, pad + l.size / 2);
      [...o.t].forEach((ch, j) => {
        const y = pad + gut + off + j * (l.size + l.letterSpacing) + l.size / 2;
        if ('ー〜（）「」'.includes(ch)) {
          c.save();
          c.translate(x, y);
          c.rotate(Math.PI / 2);
          put(ch, 0, 0);
          c.restore();
        } else put(ch, x, y);
      });
    } else {
      c.textAlign = 'left';
      const y = pad + lh * (i + 0.5);
      if (o.first && mark(l)) put(mark(l), pad + off, y);
      let x = pad + gut + off;
      for (const ch of o.t) {
        put(ch, x, y);
        x += c.measureText(ch).width + l.letterSpacing;
      }
    }
  });
}

function shape(c: CanvasRenderingContext2D, l: ShapeLayer) {
  const { w, h } = l;
  const st = l.stroke ?? { width: 6, color: l.fill ?? '#111111' };
  c.beginPath();
  if (l.shape === 'rect' || l.shape === 'ellipse') {
    const p = l.stroke ? l.stroke.width / 2 : 0;
    if (l.shape === 'rect') c.roundRect(p, p, Math.max(0, w - p * 2), Math.max(0, h - p * 2), l.radius);
    else c.ellipse(w / 2, h / 2, Math.max(0, w / 2 - p), Math.max(0, h / 2 - p), 0, 0, Math.PI * 2);
    if (l.fill) {
      c.fillStyle = l.fill;
      c.fill();
    }
    if (!l.stroke?.width) return;
  } else if (l.shape === 'chevron') {
    const p = st.width / 2;
    c.moveTo(p, p);
    c.lineTo(w - p, h / 2);
    c.lineTo(p, h - p);
  } else {
    c.moveTo(0, h / 2);
    c.lineTo(w, h / 2);
    if (l.shape === 'arrow') {
      const a = Math.min(w / 2, Math.max(h / 2, st.width * 2));
      c.moveTo(w - a, h / 2 - a);
      c.lineTo(w, h / 2);
      c.lineTo(w - a, h / 2 + a);
    }
  }
  c.lineWidth = st.width;
  c.strokeStyle = st.color;
  c.lineCap = c.lineJoin = 'round';
  c.stroke();
}
