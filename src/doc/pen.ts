/**
 * ③ の「ペン」: 手で描いた線の補正と描画。
 *
 * レイヤーには指で描いたままの点を持ち、補正は描くたびに計算する（あとから強さを変えても、元の線に戻せる）。
 * 補正の流れ: 等間隔の点にする → 角を見つけて分ける → 角の間ごとに、ずれが決まった幅に収まる一番少ない曲線を当てる。
 * 両端と角の位置は動かさない。
 */
import type { PenEnd, PenLayer } from './types';

export interface Pt { x: number; y: number }

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const mix = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
const unit = (a: Pt): Pt => {
  const n = Math.hypot(a.x, a.y) || 1;
  return { x: a.x / n, y: a.y / n };
};
export const lengthOf = (p: Pt[]) => p.reduce((t, q, i) => (i ? t + dist(q, p[i - 1]) : 0), 0);

/** 線に沿って等間隔の点にする（両端はそのまま） */
function resample(p: Pt[], step: number): Pt[] {
  const n = Math.max(1, Math.round(lengthOf(p) / step));
  const s = lengthOf(p) / n;
  const out = [p[0]];
  let need = s;
  for (let i = 1; i < p.length; i++) {
    let a = p[i - 1];
    let d = dist(a, p[i]);
    while (d >= need && out.length < n) {
      a = mix(a, p[i], need / d);
      out.push(a);
      d = dist(a, p[i]);
      need = s;
    }
    need -= d;
  }
  return [...out, p[p.length - 1]];
}

/** ならす。端に近いほど幅を狭くするので、両端は動かない */
function blur(p: Pt[], sigma: number): Pt[] {
  if (sigma < 0.3) return p;
  return p.map((q, i) => {
    const r = Math.min(Math.ceil(sigma * 2.5), i, p.length - 1 - i);
    let x = 0, y = 0, w = 0;
    for (let k = -r; k <= r; k++) {
      const g = Math.exp(-(k * k) / (2 * sigma * sigma));
      x += p[i + k].x * g;
      y += p[i + k].y * g;
      w += g;
    }
    return r ? { x: x / w, y: y / w } : q;
  });
}

/** はっきり折れている所の番号。ゆるい曲がりや、小さく回った所は入れない */
function corners(p: Pt[], win: number): number[] {
  const angle = (a: Pt, b: Pt, c: Pt, d: Pt) => Math.acos(Math.max(-1, Math.min(1, dot(unit(sub(b, a)), unit(sub(d, c))))));
  const half = Math.round(win / 2);
  const T = p.map((q, i) => (p[i - win] && p[i + win] ? angle(p[i - win], q, q, p[i + win]) : 0));
  const out: number[] = [];
  T.forEach((t, i) => {
    if (t < 0.95) return;
    // 角は、少し離れると両側がまっすぐ（離れて見ても折れは同じ）。丸い曲がりは、離れるほど折れが大きくなる
    if (angle(p[i - win], p[i - half], p[i + half], p[i + win]) > t * 1.25) return;
    for (let k = Math.max(0, i - win); k <= Math.min(p.length - 1, i + win); k++) if (T[k] > t || (T[k] === t && k < i)) return;
    out.push(i);
  });
  return out;
}

type Bez = [Pt, Pt, Pt, Pt];
const bez = ([a, b, c, d]: Bez, t: number): Pt => {
  const s = 1 - t;
  const A = s * s * s, B = 3 * s * s * t, C = 3 * s * t * t, D = t * t * t;
  return { x: A * a.x + B * b.x + C * c.x + D * d.x, y: A * a.y + B * b.y + C * c.y + D * d.y };
};
/** 点の並び a..b に、ずれが tol 以内の曲線を当てる。収まらなければ一番ずれた所で分ける（つなぎ目の向きはそろえる） */
function fit(p: Pt[], a: number, b: number, t1: Pt, t2: Pt, tol: number, wide: number, out: Bez[]): void {
  const A = p[a], B = p[b], chord = dist(A, B);
  if (b - a < 3) {
    const k = chord / 3;
    out.push([A, { x: A.x + t1.x * k, y: A.y + t1.y * k }, { x: B.x + t2.x * k, y: B.y + t2.y * k }, B]);
    return;
  }
  // 点は等間隔なので、番号がそのまま道のりの割合になる
  let u = Array.from({ length: b - a + 1 }, (_, i) => i / (b - a));
  const len = lengthOf(p.slice(a, b + 1));
  let worst = 0, at = 0;
  let curve!: Bez;
  for (let turn = 0; turn < 4; turn++) {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    u.forEach((t, i) => {
      const s = 1 - t, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b0 = s * s * s, b3 = t * t * t;
      const q = p[a + i];
      const r = { x: q.x - A.x * (b0 + b1) - B.x * (b2 + b3), y: q.y - A.y * (b0 + b1) - B.y * (b2 + b3) };
      c00 += b1 * b1;
      c01 += b1 * b2 * dot(t1, t2);
      c11 += b2 * b2;
      x0 += b1 * dot(t1, r);
      x1 += b2 * dot(t2, r);
    });
    const det = c00 * c11 - c01 * c01;
    let l = det ? (x0 * c11 - x1 * c01) / det : 0, r = det ? (c00 * x1 - c01 * x0) / det : 0;
    // 取っ手が裏返る・伸びすぎると、輪やとがりができる
    if (l < len * 0.05 || r < len * 0.05 || l > len || r > len) l = r = len / 3;
    curve = [A, { x: A.x + t1.x * l, y: A.y + t1.y * l }, { x: B.x + t2.x * r, y: B.y + t2.y * r }, B];
    worst = 0;
    u.forEach((t, i) => {
      const d = dist(bez(curve, t), p[a + i]);
      if (d > worst) (worst = d), (at = a + i);
    });
    if (worst <= tol) break;
    // それぞれの点に一番近い所を見直す
    const [P0, P1, P2, P3] = curve;
    u = u.map((t, i) => {
      const s = 1 - t, q = sub(bez(curve, t), p[a + i]);
      const d1 = { x: 3 * (s * s * (P1.x - P0.x) + 2 * s * t * (P2.x - P1.x) + t * t * (P3.x - P2.x)), y: 3 * (s * s * (P1.y - P0.y) + 2 * s * t * (P2.y - P1.y) + t * t * (P3.y - P2.y)) };
      const d2 = { x: 6 * (s * (P2.x - 2 * P1.x + P0.x) + t * (P3.x - 2 * P2.x + P1.x)), y: 6 * (s * (P2.y - 2 * P1.y + P0.y) + t * (P3.y - 2 * P2.y + P1.y)) };
      const den = dot(d1, d1) + dot(q, d2);
      return den ? Math.max(0, Math.min(1, t - dot(q, d1) / den)) : t;
    });
  }
  if (worst <= tol) return void out.push(curve);
  const m = Math.max(a + 2, Math.min(b - 2, at));
  const w = Math.max(1, Math.min(wide, Math.round((b - a) / 6), m - a, b - m));
  const t = unit(sub(p[m - w], p[m + w]));
  fit(p, a, m, t1, t, tol, wide, out);
  fit(p, m, b, { x: -t.x, y: -t.y }, t2, tol, wide, out);
}

/** 補正した線。strength 0 = 描いたまま、1 = 弱、2 = 中、3 = 強 */
export function smoothLine(raw: Pt[], strength: number): Pt[] {
  if (!strength || raw.length < 3) return raw;
  const xs = raw.map((p) => p.x), ys = raw.map((p) => p.y);
  const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const len = lengthOf(raw);
  if (size < 1e-6) return raw;
  const step = Math.max(size / 160, len / 1600);
  const p = resample(raw, step);
  if (p.length < 6) return p;
  const n = (k: number) => (size * k) / step;
  const cut = [0, ...corners(blur(p, n([0, 0.012, 0.018, 0.022][strength])), Math.max(6, Math.round(n(0.12)))), p.length - 1];
  const tol = size * [0, 0.005, 0.017, 0.036][strength];
  const pre = n([0, 0.012, 0.026, 0.036][strength]);
  const out: Pt[] = [];
  for (let i = 1; i < cut.length; i++) {
    const seg = p.slice(cut[i - 1], cut[i] + 1);
    if (seg.length < 2) continue;
    const q = blur(seg, pre), e = q.length - 1;
    const w = Math.max(1, Math.min(Math.round(n([0, 0.03, 0.05, 0.08][strength])), Math.floor(e / 3)));
    const B: Bez[] = [];
    fit(q, 0, e, unit(sub(q[w], q[0])), unit(sub(q[e - w], q[e])), tol, Math.max(2, Math.round(n(0.035))), B);
    const line = B.flatMap((b, j) => {
      const k = Math.max(4, Math.min(80, Math.ceil(lengthOf(b) / step)));
      return Array.from({ length: k + (j ? 0 : 1) }, (_, t) => bez(b, (t + (j ? 1 : 0)) / k));
    });
    // つなぎ目の曲がり具合の差を、軽くならす
    out.push(...blur(resample(line, step), n(0.012)).slice(out.length ? 1 : 0));
  }
  return out;
}

/* ---------- レイヤーの線 ---------- */
/** 始まり・頂点・終わりを通る弓なりの線。頂点では、両端を結ぶ向きと平行になる */
export function archLine([a, m, b]: Pt[]): Pt[] {
  const c = { x: 2 * m.x - (a.x + b.x) / 2, y: 2 * m.y - (a.y + b.y) / 2 };
  return Array.from({ length: 65 }, (_, i) => mix(mix(a, c, i / 64), mix(c, b, i / 64), i / 64));
}
const memo = new WeakMap<number[], { key: string; line: Pt[] }>();
/** 箱の左上を原点にした線（ページの px）。動かしている間は計算し直さない */
export function penLine(l: PenLayer): Pt[] {
  const key = `${l.w}/${l.h}/${l.smooth}`;
  const m = memo.get(l.pts);
  if (m?.key === key) return m.line;
  const raw: Pt[] = [];
  for (let i = 0; i + 1 < l.pts.length; i += 2) raw.push({ x: l.pts[i] * l.w, y: l.pts[i + 1] * l.h });
  const line = l.arch ? archLine(raw) : smoothLine(raw, l.smooth);
  memo.set(l.pts, { key, line });
  return line;
}
/** 描いた点（ページの座標）を囲む箱と、箱の中の割合にした点。細い線でもつかめるように、箱は線の太さより小さくしない */
export function boxOf(p: Pt[], width: number, arch = false): Pick<PenLayer, 'x' | 'y' | 'w' | 'h' | 'pts'> {
  const all = arch ? archLine(p) : p;
  const xs = all.map((q) => q.x), ys = all.map((q) => q.y);
  const pad = Math.max(8, width / 2);
  const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
  const w = Math.max(...xs) + pad - x, h = Math.max(...ys) + pad - y;
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  return { x, y, w, h, pts: p.flatMap((q) => [r((q.x - x) / w), r((q.y - y) / h)]) };
}
/** (x, y) と線のいちばん近い距離（箱の左上が原点） */
export function nearLine(l: PenLayer, x: number, y: number): number {
  const L = penLine(l), q = { x, y };
  let best = dist(L[0], q);
  for (let i = 1; i < L.length; i++) {
    const d = sub(L[i], L[i - 1]), n = dot(d, d);
    const t = n ? Math.max(0, Math.min(1, dot(sub(q, L[i - 1]), d) / n)) : 0;
    best = Math.min(best, dist(mix(L[i - 1], L[i], t), q));
  }
  return best;
}

/* ---------- 描く ---------- */
/** 線の終わりから道のりで d だけ手前までにする */
function trim(p: Pt[], d: number): Pt[] {
  const out = [...p];
  while (out.length > 1) {
    const b = out[out.length - 1], a = out[out.length - 2], n = dist(a, b);
    if (n > d) {
      out[out.length - 1] = mix(b, a, d / n);
      return out;
    }
    d -= n;
    out.pop();
  }
  return out;
}

/** 鉛筆のかすれ。つなぎ目の出ない小さな紙を 1 枚だけ作り、色を付けて使い回す（いつ描いても同じ模様） */
const TILE = 256;
const tiles = new Map<string, HTMLCanvasElement>();
function grain(color: string, rough: boolean): HTMLCanvasElement {
  const key = `${color}/${rough}`;
  const had = tiles.get(key);
  if (had) return had;
  let s = 20260101;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const layer = (n: number) => {
    const v = Array.from({ length: n * n }, rnd);
    return (x: number, y: number) => {
      const fx = (x / TILE) * n, fy = (y / TILE) * n, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, w = fy - iy;
      const g = (a: number, b: number) => v[((b + iy) % n) * n + ((a + ix) % n)];
      return (g(0, 0) * (1 - u) + g(1, 0) * u) * (1 - w) + (g(0, 1) * (1 - u) + g(1, 1) * u) * w;
    };
  };
  const fine = layer(TILE), mid = layer(TILE / 2), wide = layer(TILE / 8);
  const c = document.createElement('canvas');
  c.width = c.height = TILE;
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.fillRect(0, 0, TILE, TILE);
  const d = g.getImageData(0, 0, TILE, TILE);
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++) {
      const n = fine(x, y) * 0.4 + mid(x, y) * 0.4 + wide(x, y) * 0.2;
      const a = rough ? (n - 0.42) * 5 : 0.35 + (n - 0.3) * 2.4;
      d.data[(y * TILE + x) * 4 + 3] = Math.round(255 * Math.max(0, Math.min(0.95, a)));
    }
  g.putImageData(d, 0, 0);
  if (tiles.size > 23) tiles.clear();
  tiles.set(key, c);
  return c;
}

/** 端の形の大きさ（線の太さに合わせる） */
const HEAD: Record<PenEnd, (w: number) => number> = {
  none: () => 0,
  arrow: (w) => Math.max(12, w * 4),
  round: (w) => Math.max(8, w * 2.6),
  bar: (w) => Math.max(14, w * 4),
};
/** 線の外にはみ出す分（描く範囲を決めるため） */
export const penOver = (l: PenLayer) => l.width / 2 + (l.pen === 'marker' ? 0 : Math.max(HEAD[l.start](l.width), HEAD[l.end](l.width))) + 2;

/** 箱の左上を原点にして描く。透明度は呼ぶ側でかける */
export function drawPen(c: CanvasRenderingContext2D, l: PenLayer): void {
  const lw = l.width, marker = l.pen === 'marker';
  let line = penLine(l);
  const total = lengthOf(line);
  const paint = (rough: boolean): string | CanvasPattern => {
    if (l.pen !== 'pencil') return l.color;
    const p = c.createPattern(grain(l.color, rough), 'repeat');
    p?.setTransform(new DOMMatrix([1.3, 0, 0, 1.3, (l.pts[0] * 9973) % TILE, (l.pts[1] * 7919) % TILE]));
    return p ?? l.color;
  };
  c.lineJoin = 'round';
  if (total < 0.5) {
    // 点を打っただけ
    const { x, y } = line[0];
    c.fillStyle = paint(false);
    c.beginPath();
    if (marker) c.rect(x - lw / 4, y - lw / 2, lw / 2, lw);
    else c.arc(x, y, lw / 2, 0, Math.PI * 2);
    c.fill();
    return;
  }
  const heads: (() => void)[] = [];
  const cap = (kind: PenEnd) => {
    if (marker || kind === 'none') return;
    const tip = line[line.length - 1];
    const size = Math.min(HEAD[kind](lw), total * 0.4);
    // 描き終わりの手ぶれで向きが狂わないように、少し手前から見た向きにする
    const back = trim(line, Math.min(total * 0.4, Math.max(size, lw * 3)));
    const d = unit(sub(tip, back[back.length - 1])), n = { x: -d.y, y: d.x };
    if (kind === 'arrow') line = trim(line, size * 0.85);
    heads.push(() => {
      c.beginPath();
      if (kind === 'round') c.arc(tip.x, tip.y, size / 2, 0, Math.PI * 2);
      else if (kind === 'arrow') {
        c.moveTo(tip.x, tip.y);
        c.lineTo(tip.x - d.x * size + n.x * size * 0.5, tip.y - d.y * size + n.y * size * 0.5);
        c.lineTo(tip.x - d.x * size - n.x * size * 0.5, tip.y - d.y * size - n.y * size * 0.5);
        c.closePath();
      } else {
        const h = size / 2, t = lw / 2;
        c.moveTo(tip.x + n.x * h + d.x * t, tip.y + n.y * h + d.y * t);
        c.lineTo(tip.x - n.x * h + d.x * t, tip.y - n.y * h + d.y * t);
        c.lineTo(tip.x - n.x * h - d.x * t, tip.y - n.y * h - d.y * t);
        c.lineTo(tip.x + n.x * h - d.x * t, tip.y + n.y * h - d.y * t);
        c.closePath();
      }
      c.fill();
    });
  };
  cap(l.end);
  line = [...line].reverse();
  cap(l.start);
  line = [...line].reverse();
  const dash = marker ? 'solid' : l.dash;
  const len = lengthOf(line);
  // 両端がちょうど線（点）で終わるように、間を伸び縮みさせる
  if (dash !== 'solid') {
    const on = dash === 'dot' ? 0.01 : lw * 3, off = dash === 'dot' ? lw * 2.2 : lw * 2.4;
    const n = Math.max(1, Math.round((len - on) / (on + off)));
    c.setLineDash([on, Math.max(0.1, (len - on) / n - on)]);
  }
  c.lineCap = dash === 'dash' || marker ? 'butt' : 'round';
  const stroke = (w: number, rough: boolean) => {
    c.strokeStyle = paint(rough);
    c.lineWidth = w;
    c.beginPath();
    line.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.stroke();
  };
  if (l.pen === 'pencil') {
    // ふちはざらざら、芯は少し濃く
    stroke(lw, true);
    stroke(lw * 0.7, false);
  } else stroke(lw, false);
  c.setLineDash([]);
  c.fillStyle = paint(false);
  heads.forEach((f) => f());
}
