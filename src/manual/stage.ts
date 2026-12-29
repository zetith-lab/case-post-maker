/** 真ん中のキャンバス: 描く・押して選ぶ・動かす・大きさ・回転・目安線・拡大縮小・その場で文字を打つ */
import { blurEllipses, eyeBase, eyeRef } from '../doc/model';
import { photoMatrix, renderLayer } from '../doc/render';
import { apply, scaleOf } from '../render';
import { boxOf } from '../doc/pen';
import type { Pt } from '../doc/pen';
import type { Doc, Layer, Page, PenLayer, PhotoLayer, RenderCtx, TextLayer } from '../doc/types';
import { newLayer, renderPage } from './deps';
import { esc, ic } from './dom';
import { aabb, archPts, clamp, fitText, hit, isLine, mapLayers, moveBy, normDeg, rot, rotateAbout, scaleAbout, setArch, setEdge, union } from './ops';
import type { Box } from './ops';
import { addStroke } from './penbar';
import type { Ed } from './state';

const PAD = 56;
const MAX_PX = 9e6;
/** 目元ぼかしの大きさの倍率の範囲（右の設定のスライダーも同じ） */
export const EYE_MIN = 0.3, EYE_MAX = 4;
type Edge = 'l' | 'r' | 't' | 'b';
interface Gesture {
  /** 動かす前のページ。途中の値は必ずここから計算する */
  base: Page;
  doc: Doc;
  ids: Set<string>;
  /** 一緒に描き直すもの（ペアの相手の枠も変わるとき） */
  draw?: Set<string>;
  sx: number; sy: number; cx: number; cy: number;
  /** まだ動かしたとみなさない間は false（押しただけ） */
  on: boolean;
  slop: number;
  move(x: number, y: number, e: PointerEvent): void;
  /** 動かさずに離したとき */
  tap?(): void;
  /** ページを直さない操作（画面を動かす・囲んで選ぶ） */
  free?: boolean;
}

export interface Stage {
  el: HTMLElement;
  zoomBy(k: number): void;
  fit(): void;
  startText(id: string): void;
  endText(): void;
  repaint(): void;
  destroy(): void;
}

export function makeStage(ed: Ed, ctx: RenderCtx, on: { zoom(z: number): void; pickPhoto(id: string): void; locked(): void }): Stage {
  const el = document.createElement('div');
  el.className = 'mn-stage';
  el.innerHTML = `<div class="mn-pad"><div class="mn-page"><canvas></canvas><canvas class="mn-live" hidden></canvas><div class="mn-ov"><div class="mn-deco"></div></div></div></div>
    <div class="mn-crop" hidden><span>写真をドラッグして動かす</span><button data-crop-ok>${ic('check', 16)}完了</button></div>
    <div class="mn-crop mn-blurbar" hidden><span>楕円を動かす・端を引いて大きさを変える</span><button>${ic('check', 16)}完了</button></div>`;
  const pad = el.querySelector<HTMLElement>('.mn-pad')!;
  const pageEl = el.querySelector<HTMLElement>('.mn-page')!;
  const cv = pageEl.querySelector('canvas')!;
  const ov = pageEl.querySelector<HTMLElement>('.mn-ov')!;
  /** 枠・目安線だけを描き直す入れ物（文字の欄は外さない。外すと入力が終わってしまう） */
  const deco = ov.querySelector<HTMLElement>('.mn-deco')!;
  const cropBar = el.querySelector<HTMLElement>('.mn-crop:not(.mn-blurbar)')!;
  const blurBar = el.querySelector<HTMLElement>('.mn-blurbar')!;
  const g2 = cv.getContext('2d')!;
  /** 描いている途中の線だけを出す紙。ページ全体を描き直さないので、指に遅れない */
  const live = pageEl.querySelector<HTMLCanvasElement>('.mn-live')!;

  /* ---------- 大きさ ---------- */
  let z = 1;
  let fitting = true;
  const layout = () => {
    const p = ed.page;
    pageEl.style.width = `${p.w * z}px`;
    pageEl.style.height = `${p.h * z}px`;
    on.zoom(z);
  };
  const fit = () => {
    const p = ed.page;
    const m = (ed.pen ? 20 : PAD) * 2;
    const w = el.clientWidth - m, hh = el.clientHeight - m;
    if (w <= 0 || hh <= 0) return;
    z = clamp(Math.min(w / p.w, hh / p.h), 0.05, 4);
    fitting = true;
    layout();
    el.scrollTo((pad.scrollWidth - el.clientWidth) / 2, (pad.scrollHeight - el.clientHeight) / 2);
    paint();
  };
  /** 画面の (cx, cy) の下にある絵を動かさずに拡大縮小する */
  const zoomTo = (nz: number, cx?: number, cy?: number) => {
    const s = el.getBoundingClientRect();
    cx ??= s.left + s.width / 2;
    cy ??= s.top + s.height / 2;
    const r = pageEl.getBoundingClientRect();
    const px = (cx - r.left) / z, py = (cy - r.top) / z;
    z = clamp(nz, 0.05, 5);
    fitting = false;
    layout();
    const r2 = pageEl.getBoundingClientRect();
    el.scrollLeft += r2.left + px * z - cx;
    el.scrollTop += r2.top + py * z - cy;
    paint();
  };
  const ro = new ResizeObserver(() => (fitting ? fit() : paint()));
  ro.observe(el);

  /* ---------- 描画 ---------- */
  let raf = 0;
  let guides: { v: number[]; h: number[] } = { v: [], h: [] };
  let badge = '';
  let marquee: Box | null = null;
  let cache: { below: HTMLCanvasElement; above: HTMLCanvasElement | null; ids: Set<string>; key: string } | null = null;
  const paint = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };
  const scaleNow = (p: Page) => Math.min(z * (window.devicePixelRatio || 1), Math.sqrt(MAX_PX / (p.w * p.h)), 2);
  const draw = () => {
    raf = 0;
    if (!el.isConnected) return;
    const p0 = ed.page;
    const p = ed.editing ? { ...p0, layers: p0.layers.filter((l) => l.id !== ed.editing) } : p0;
    const scale = scaleNow(p);
    const key = `${p.id}/${scale}`;
    // 前後ペアの相手は、動かしている間に分けた残りや別のページにいるので、元のページごと渡す
    const pages = [p0, ...ed.doc.pages.filter((q) => q !== p0)];
    // 動かしている間は、動かさないものを描きためて使い回す（写真が多くても重くならない）
    const ids = gest?.on && !gest.free ? (gest.draw ?? gest.ids) : null;
    if (ids && cache?.key !== key) {
      const idx = p.layers.flatMap((l, i) => (ids.has(l.id) ? [i] : []));
      const a = idx[0], b = idx[idx.length - 1];
      if (idx.length && b - a + 1 === idx.length) {
        const up = p.layers.slice(b + 1);
        cache = {
          key, ids,
          below: renderPage({ ...p, layers: p.layers.slice(0, a) }, ctx, { scale, pages }),
          above: up.some((l) => !l.hidden) ? renderPage({ ...p, bg: null, bgImage: null, layers: up }, ctx, { scale, pages }) : null,
        };
      }
    }
    if (!ids) cache = null;
    const pics = cache
      ? [cache.below, renderPage({ ...p, bg: null, bgImage: null, layers: p.layers.filter((l) => cache!.ids.has(l.id)) }, ctx, { scale, pages }), cache.above]
      : [renderPage(p, ctx, { scale, pages })];
    const first = pics[0]!;
    if (cv.width !== first.width || cv.height !== first.height) {
      cv.width = first.width;
      cv.height = first.height;
    } else g2.clearRect(0, 0, cv.width, cv.height);
    pics.forEach((x) => x && g2.drawImage(x, 0, 0));
    if (!ink) live.hidden = true;
    overlay();
  };

  /* ---------- 選択の枠 ---------- */
  const handlesOf = (l: Layer): { corners: boolean; edges: Edge[] } => {
    if (isLine(l)) return { corners: false, edges: ['l', 'r'] };
    if (l.kind === 'pen' && l.arch) return { corners: false, edges: [] };
    if (l.kind === 'text') return { corners: true, edges: l.vertical ? ['t', 'b'] : ['l', 'r'] };
    if (l.kind === 'logo' || (l.kind === 'image' && (l.clip === 'none' || l.clip === 'circle'))) return { corners: true, edges: [] };
    return { corners: true, edges: ['l', 'r', 't', 'b'] };
  };
  const boxHtml = (b: Box, deg: number, cls: string, inner = '') =>
    `<div class="mn-box ${cls}" style="left:${b.x * z}px;top:${b.y * z}px;width:${b.w * z}px;height:${b.h * z}px;transform:rotate(${deg}deg)">${inner}</div>`;
  const handleHtml = (b: Box, hs: { corners: boolean; edges: Edge[] }) => {
    const w = b.w * z, hh = b.h * z;
    return (
      (hs.corners ? ['tl', 'tr', 'bl', 'br'].map((c) => `<i class="mn-hd c ${c}" data-h="${c}"></i>`).join('') : '') +
      hs.edges
        .filter((e) => !hs.corners || (e === 'l' || e === 'r' ? hh : w) > 46)
        .map((e) => `<i class="mn-hd e ${e}" data-h="${e}"></i>`)
        .join('') +
      `<i class="mn-hd rot" data-h="rot">${ic('rotate', 16)}</i>`
    );
  };
  /** 曲線の両端と頂点の丸 */
  const archHtml = (l: Layer) =>
    l.kind === 'pen' && l.arch ? [0, 1, 2].map((i) => `<i class="mn-hd pt${i === 1 ? ' top' : ''}" data-h="pt" style="left:${l.pts[i * 2] * 100}%;top:${l.pts[i * 2 + 1] * 100}%"></i>`).join('') : '';
  /** 目元ぼかしの楕円（写真欄の左上が原点・ページのピクセル）。refs = 倍率 1 のときの横・縦の半径 */
  const eyesOf = (l: PhotoLayer) => {
    const src = l.shotId ? ctx.photo(l.shotId) : undefined;
    const M = photoMatrix(l, ed.page, ctx, { pages: ed.doc.pages });
    if (!src || !M) return null;
    const s = scaleOf(M), a = eyeBase(src);
    return {
      M, s,
      eyes: blurEllipses(l, a).map((e, i) => {
        const c = apply(M, e.cx, e.cy);
        return { x: c.x, y: c.y, rx: e.rx * s, ry: e.ry * s, ref: eyeRef(a, i).rx };
      }),
    };
  };
  /** つまみを付けている楕円（最後に触った方）。両方に付けると、間のつまみが重なって押し間違える */
  let grip = 0;
  const eyesHtml = (l: PhotoLayer) => {
    const E = eyesOf(l)?.eyes ?? [];
    const at = Math.min(ed.eyeOf(l) ?? grip, E.length - 1);
    const mid = E.reduce((t, e) => t + e.x, 0) / (E.length || 1);
    return E.map((e, i) => {
      const w = e.rx * 2 * z, hh = e.ry * 2 * z;
      // 小さいときは、相手の目と反対側と下だけにする
      const side = E.length > 1 && w < 90 ? [e.x > mid ? 'r' : 'l'] : ['l', 'r'];
      const hs = i !== at ? [] : [...side, ...(hh < 60 ? ['b'] : ['t', 'b'])];
      return `<div class="mn-eye ${(ed.eyeOf(l) ?? i) === i ? 'on' : ''}" style="left:${(e.x - e.rx) * z}px;top:${(e.y - e.ry) * z}px;width:${w}px;height:${hh}px">${E.length > 2 ? `<b>${i + 1}</b>` : ''}${hs.map((k) => `<i class="mn-eh ${k}" data-eh="${i}${k}"></i>`).join('')}</div>`;
    }).join('');
  };
  const overlay = () => {
    const sel = ed.selected;
    let s = '';
    const busy = gest?.on && !gest.free;
    const bl = ed.blurring;
    if (bl) s += boxHtml(bl, bl.rot, 'sub', eyesHtml(bl));
    else if (ed.crop) {
      const l = ed.layer(ed.crop);
      if (l) s += boxHtml(l, l.rot, 'crop', `<u></u><i class="mn-hd rot" data-h="prot" title="中の写真だけ傾ける">${ic('rotate', 16)}</i>`);
    } else if (ed.editing || ed.pen) {
      /* 文字の欄・描いている線だけ見せる */
    } else if (sel.length === 1) {
      const l = sel[0];
      s += boxHtml(l, l.rot, (l.locked ? 'locked ' : '') + (l.hidden ? 'ghost' : ''), l.locked || l.hidden ? '' : handleHtml(l, handlesOf(l)) + archHtml(l));
    } else if (sel.length) {
      s += sel.map((l) => boxHtml(l, l.rot, 'sub')).join('');
      const b = union(sel.map(aabb));
      const free = sel.some((l) => !l.locked);
      s += boxHtml(b, 0, 'multi', free ? handleHtml(b, { corners: true, edges: [] }) : '');
    }
    const p = ed.page;
    s += guides.v.map((x) => `<b class="mn-g v" style="left:${x * z}px"></b>`).join('') + guides.h.map((y) => `<b class="mn-g h" style="top:${y * z}px"></b>`).join('');
    if (marquee) s += boxHtml(marquee, 0, 'marq');
    if (busy && badge && sel.length) {
      const b = union(sel.map(aabb));
      s += `<span class="mn-badge" style="left:${clamp(b.x + b.w / 2, 0, p.w) * z}px;top:${(b.y + b.h) * z + 12}px">${esc(badge)}</span>`;
    }
    deco.innerHTML = s;
    cropBar.hidden = !ed.crop;
    const c = ed.layer(ed.crop);
    if (c?.kind === 'photo') cropBar.querySelector('span')!.textContent = `ドラッグで移動・丸い矢印で傾き ${c.adjust.rot.toFixed(1)}°`;
    blurBar.hidden = !bl;
  };

  /* ---------- 目安線 ---------- */
  const targets = (p: Page, ids: Set<string>) => {
    const xs = [0, p.w / 2, p.w], ys = [0, p.h / 2, p.h];
    for (const l of p.layers) {
      if (ids.has(l.id) || l.hidden) continue;
      const b = aabb(l);
      xs.push(b.x, b.x + b.w / 2, b.x + b.w);
      ys.push(b.y, b.y + b.h / 2, b.y + b.h);
    }
    return { xs, ys };
  };
  const snap1 = (vals: number[], T: number[]) => {
    const lim = 10 / z;
    let best = Infinity, line = 0;
    for (const v of vals) for (const t of T) if (Math.abs(t - v) < Math.abs(best)) (best = t - v), (line = t);
    return Math.abs(best) <= lim ? { d: best, line: [line] } : { d: 0, line: [] as number[] };
  };

  /* ---------- ペン ---------- */
  /** 描いている途中の線 */
  let ink: { id: number; type: string; pts: Pt[]; len: number; raf: number } | null = null;
  /** ペンシルを使っているか。使っている間は、指 1 本では描かない（手のひらで線が入らないように） */
  let pencil = { used: false, last: -Infinity };
  const strokeOf = (pts: Pt[], smooth: PenLayer['smooth']): PenLayer => {
    const { opacity, ...st } = ed.pen!;
    return { ...newLayer('pen'), ...st, ...boxOf(pts, st.width), smooth, opacity };
  };
  const inkDraw = () => {
    if (!ink || !ed.pen) return;
    ink.raf = 0;
    if (live.width !== cv.width || live.height !== cv.height) (live.width = cv.width), (live.height = cv.height);
    const g = live.getContext('2d')!;
    g.resetTransform();
    g.clearRect(0, 0, live.width, live.height);
    g.setTransform(cv.width / ed.page.w, 0, 0, cv.height / ed.page.h, 0, 0);
    // 途中は、引いたままの線を見せる
    renderLayer(g, strokeOf(ink.pts, 0), ed.page, ctx);
    live.hidden = false;
  };
  const inkTo = (e: PointerEvent) => {
    if (!ink) return;
    const all = e.getCoalescedEvents?.() ?? [];
    for (const q of all.length ? all : [e]) {
      const [x, y] = at(q);
      const a = ink.pts[ink.pts.length - 1];
      const d = a ? Math.hypot(x - a.x, y - a.y) : Infinity;
      if (d < 0.7 / z) continue;
      if (a) ink.len += d * z;
      ink.pts.push({ x, y });
    }
    if (!ink.raf) ink.raf = requestAnimationFrame(inkDraw);
  };
  const inkEnd = (keep: boolean) => {
    const k = ink;
    ink = null;
    if (!k) return;
    cancelAnimationFrame(k.raf);
    if (keep && ed.pen) addStroke(ed, strokeOf(k.pts, ed.pen.smooth));
    paint();
  };
  /** 描くモードで押したとき。true = ここで受けた（ほかの操作には渡さない） */
  const inkDown = (e: PointerEvent): boolean => {
    if (e.pointerType === 'pen') {
      // 先に手のひらが触れていたら、そちらは無かったことにする
      if (ink?.type === 'touch') inkEnd(false);
      pinch = null;
      pts.clear();
      pencil = { used: true, last: Infinity };
    } else if (e.pointerType === 'touch') {
      if (pencil.last === Infinity || e.timeStamp - pencil.last < 500) return true;
      // しっかり描いている途中に 2 本目が触れても、線は消さない
      if (ink && ink.len > 40) return true;
    }
    pts.set(e.pointerId, e);
    if (pts.size > 1) {
      inkEnd(false);
      return false;
    }
    if (e.pointerType === 'touch' && pencil.used) return true;
    ink = { id: e.pointerId, type: e.pointerType, pts: [], len: 0, raf: 0 };
    inkTo(e);
    return true;
  };

  /* ---------- 操作 ---------- */
  let gest: Gesture | null = null;
  const pts = new Map<number, PointerEvent>();
  let pinch: { d: number; z: number; mx: number; my: number; zoom0?: number; rot0: number; a: number } | null = null;
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = pageEl.getBoundingClientRect();
    return [(e.clientX - r.left) / z, (e.clientY - r.top) / z];
  };
  const begin = (e: PointerEvent, ids: Set<string>, move: Gesture['move'], more: Partial<Gesture> = {}) => {
    const [x, y] = at(e);
    gest = { base: ed.page, doc: ed.doc, ids, sx: x, sy: y, cx: e.clientX, cy: e.clientY, on: false, slop: { mouse: 3, pen: 4 }[e.pointerType] ?? 7, move, ...more };
  };
  const free = () => new Set(ed.selected.filter((l) => !l.locked).map((l) => l.id));
  const put = (f: (l: Layer) => Layer) => {
    const g = gest!;
    ed.put(g.doc, g.ids, f, true);
  };

  const startMove = (e: PointerEvent, tap?: () => void) => {
    const ids = free();
    const base = ed.page;
    const b0 = ids.size ? union(base.layers.filter((l) => ids.has(l.id)).map(aabb)) : null;
    const T = targets(base, ids);
    begin(e, ids, (x, y, ev) => {
      if (!b0) return;
      let dx = x - gest!.sx, dy = y - gest!.sy;
      if (ev.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      const bx = b0.x + dx, by = b0.y + dy;
      const a = snap1([bx, bx + b0.w / 2, bx + b0.w], T.xs), b = snap1([by, by + b0.h / 2, by + b0.h], T.ys);
      guides = { v: a.line, h: b.line };
      badge = `${Math.round(bx + a.d)}, ${Math.round(by + b.d)}`;
      put((l) => moveBy(l, dx + a.d, dy + b.d));
    }, { tap });
    if (!ids.size) gest!.move = () => {};
  };

  const startHandle = (e: PointerEvent, k: string) => {
    const ids = free();
    const L = ed.page.layers.filter((l) => ids.has(l.id));
    if (!L.length) return;
    const one = L.length === 1 && ed.sel.size === 1 ? L[0] : null;
    const deg = one?.rot ?? 0;
    const pairs = new Set(L.flatMap((l) => (l.kind === 'photo' && l.pairId ? [l.pairId] : [])));
    const draw = ed.link && pairs.size ? new Set([...ids, ...ed.page.layers.filter((l) => l.kind === 'photo' && l.pairId && pairs.has(l.pairId)).map((l) => l.id)]) : undefined;
    const b: Box = one ?? union(ed.selected.map(aabb));
    const mx = b.x + b.w / 2, my = b.y + b.h / 2;
    if (k === 'rot') {
      const [sx, sy] = at(e);
      const a0 = Math.atan2(sy - my, sx - mx);
      begin(e, ids, (x, y, ev) => {
        let d = ((Math.atan2(y - my, x - mx) - a0) * 180) / Math.PI;
        let r = normDeg(deg + d);
        const step = ev.shiftKey ? 15 : 45;
        const near = Math.round(r / step) * step;
        if (ev.shiftKey || Math.abs(r - near) < 3) r = near;
        r = Math.round(r * 10) / 10;
        d = r - deg;
        badge = `${one?.kind === 'photo' ? '枠ごと ' : ''}${normDeg(r)}°`;
        put((l) => rotateAbout(l, d, mx, my));
      });
    } else if (k.length === 2) {
      const ux = k[1] === 'l' ? -1 : 1, uy = k[0] === 't' ? -1 : 1;
      const [vx, vy] = rot((ux * b.w) / 2, (uy * b.h) / 2, deg);
      const ax = mx - vx, ay = my - vy; // 反対の角（動かさない）
      const len2 = 4 * (vx * vx + vy * vy);
      const min = Math.max(...L.map((l) => 8 / Math.min(l.w, l.h)), 0.02);
      const T = targets(ed.page, ids);
      begin(e, ids, (x, y) => {
        const px = mx + vx + x - gest!.sx - ax, py = my + vy + y - gest!.sy - ay;
        let s = Math.max(min, (px * 2 * vx + py * 2 * vy) / len2);
        guides = { v: [], h: [] };
        if (!deg) {
          // 動かしている角を、ページの端・まん中や、ほかのものの端にそろえる（縦横の近い方）
          const cx = ax + 2 * vx * s, cy = ay + 2 * vy * s;
          const a = snap1([cx], T.xs), b = snap1([cy], T.ys);
          const sa = vx ? (cx + a.d - ax) / (2 * vx) : s, sb = vy ? (cy + b.d - ay) / (2 * vy) : s;
          if (a.line.length && (!b.line.length || Math.abs(a.d) <= Math.abs(b.d))) (s = Math.max(min, sa)), (guides = { v: a.line, h: [] });
          else if (b.line.length) (s = Math.max(min, sb)), (guides = { v: [], h: b.line });
        }
        badge = one?.kind === 'text' ? `テキスト ${Math.round(one.size * s)}` : `${Math.round(b.w * s)} × ${Math.round(b.h * s)}`;
        put((l) => scaleAbout(l, s, ax, ay));
      }, { draw });
    } else if (one) {
      const edge = k as Edge;
      const hz = edge === 'l' || edge === 'r';
      const sg = edge === 'l' || edge === 't' ? -1 : 1;
      const T = targets(ed.page, ids);
      begin(e, ids, (x, y) => {
        const [dx, dy] = rot(x - gest!.sx, y - gest!.sy, -deg);
        let d = (hz ? dx : dy) * sg;
        guides = { v: [], h: [] };
        if (!deg) {
          const now = (hz ? one.x : one.y) + (sg > 0 ? (hz ? one.w : one.h) : 0) + d * sg;
          const s = snap1([now], hz ? T.xs : T.ys);
          d += s.d * sg;
          guides = hz ? { v: s.line, h: [] } : { v: [], h: s.line };
        }
        const size = Math.max(one.kind === 'text' ? one.size * 1.2 : 8, (hz ? one.w : one.h) + d);
        put((l) => {
          const n = setEdge(l, edge, size);
          return n.kind === 'text' ? fitText(n) : n;
        });
        const n = ed.layer(one.id)!;
        badge = `${Math.round(n.w)} × ${Math.round(n.h)}`;
      }, { draw });
    }
  };

  /** 曲線の両端か頂点を動かす。ほかの 2 点は動かさない */
  const startPoint = (e: PointerEvent) => {
    const l = ed.selected[0];
    if (l?.kind !== 'pen' || !l.arch || l.locked) return;
    const P = archPts(l), [sx, sy] = at(e);
    // 小さい曲線では丸の当たりが重なるので、押した所にいちばん近い点を選ぶ
    const i = P.map((p, j) => ({ j, d: Math.hypot(p.x - sx, p.y - sy) })).sort((a, b) => a.d - b.d)[0].j;
    const T = targets(ed.page, new Set([l.id]));
    begin(e, new Set([l.id]), (x, y) => {
      let q = { x: P[i].x + x - gest!.sx, y: P[i].y + y - gest!.sy };
      guides = { v: [], h: [] };
      badge = '';
      if (i === 1) {
        // 頂点は、左右対称になる所の近くでそろえる
        const [a, , b] = P, n = Math.hypot(b.x - a.x, b.y - a.y);
        if (n > 1) {
          const ux = (b.x - a.x) / n, uy = (b.y - a.y) / n;
          const off = (q.x - (a.x + b.x) / 2) * ux + (q.y - (a.y + b.y) / 2) * uy;
          if (Math.abs(off) < 6 / z) (q = { x: q.x - ux * off, y: q.y - uy * off }), (badge = '左右対称');
        }
      } else {
        const a = snap1([q.x], T.xs), b = snap1([q.y], T.ys);
        q = { x: q.x + a.d, y: q.y + b.d };
        guides = { v: a.line, h: b.line };
      }
      put((o) => (o.kind === 'pen' ? setArch(o, P.map((p, j) => (j === i ? q : p))) : o));
    }, { slop: 3 });
  };

  /** 枠の中で写真を動かす */
  const startCrop = (e: PointerEvent, id: string) => {
    const base = ed.page;
    begin(e, new Set(base.layers.map((l) => l.id)), (x, y) => {
      const l = base.layers.find((q) => q.id === id);
      if (l?.kind !== 'photo') return;
      const [dx, dy] = rot(x - gest!.sx, y - gest!.sy, -l.rot);
      ed.doc = gest!.doc;
      ed.editPhoto([id], (q) => ({ ...q, adjust: { ...q.adjust, dx: l.adjust.dx + dx / l.w, dy: l.adjust.dy + dy / l.h } }), true);
      badge = '';
    });
  };

  /** 写真の傾き。設定のスライダーと同じ範囲で、まっすぐ（0°）の近くは 0° にそろえる */
  const tilt = (deg: number) => (Math.abs(deg) < 0.4 ? 0 : clamp(Math.round(deg * 10) / 10, -20, 20));
  /** 枠はそのままで、中の写真だけ傾ける */
  const startTilt = (e: PointerEvent, id: string) => {
    const base = ed.page;
    const l = base.layers.find((q) => q.id === id);
    if (l?.kind !== 'photo') return;
    const mx = l.x + l.w / 2, my = l.y + l.h / 2;
    const [sx, sy] = at(e);
    const a0 = Math.atan2(sy - my, sx - mx);
    begin(e, new Set(base.layers.map((q) => q.id)), (x, y) => {
      const v = tilt(l.adjust.rot + normDeg(((Math.atan2(y - my, x - mx) - a0) * 180) / Math.PI));
      ed.doc = gest!.doc;
      ed.editPhoto([id], (q) => ({ ...q, adjust: { ...q.adjust, rot: v } }), true);
      badge = `写真 ${v}°`;
    });
  };

  /** 目元ぼかしの楕円を動かす・端を引く。k = m（動かす）か、引いている端 */
  const startEye = (e: PointerEvent, l: PhotoLayer, i: number, k: string) => {
    const E = eyesOf(l);
    const at0 = E?.eyes[i];
    if (!E || !at0) return;
    grip = i;
    if (ed.eyeOf(l) !== null) ed.eye = i;
    ed.emit('view');
    const only = ed.eyeOf(l);
    const { M, s } = E;
    begin(e, new Set(ed.page.layers.map((q) => q.id)), (x, y) => {
      const [dx, dy] = rot(x - gest!.sx, y - gest!.sy, -l.rot);
      // 引いた分の倍率。まん中は動かさない
      const hz = k === 'l' || k === 'r';
      const r = hz ? at0.rx : at0.ry;
      const grow = k === 'm' ? 1 : Math.max(0.05, (r + (hz ? dx : dy) * (k === 'l' || k === 't' ? -1 : 1)) / r);
      // 枠の中の動き → 写真の座標の動き（M は回転と拡大だけ）
      const px = (M[0] * dx + M[1] * dy) / (s * s), py = (M[2] * dx + M[3] * dy) / (s * s);
      ed.doc = gest!.doc;
      ed.editPhoto([l.id], (q) => ed.withTunes(q, ed.tunes(q).map((t, j) => {
        if (only !== null && j !== only) return t;
        if (k === 'm') return { ...t, dx: t.dx + px / E.eyes[j].ref, dy: t.dy + py / E.eyes[j].ref };
        return hz ? { ...t, w: clamp(t.w * grow, EYE_MIN, EYE_MAX) } : { ...t, h: clamp(t.h * grow, EYE_MIN, EYE_MAX) };
      })), true);
      const n = ed.tunes(ed.layer(l.id) as PhotoLayer)[i];
      badge = k === 'm' ? 'ぼかしの位置' : `${hz ? '横' : '縦'} ${Math.round((hz ? n.w : n.h) * 100)}%`;
    }, { slop: 3 }); // 楕円は小さいので、少しの動きから始める
  };

  const endGesture = (cancel = false) => {
    const g = gest;
    gest = null;
    guides = { v: [], h: [] };
    badge = '';
    marquee = null;
    cache = null;
    if (!g) return;
    if (cancel && g.on && !g.free) ed.setDoc(g.doc, true);
    else if (g.on && !g.free) ed.commit();
    else if (!g.on && !cancel) g.tap?.();
    paint();
  };

  /** 画面だけを動かす */
  const pan = (e: PointerEvent, tap?: () => void) => {
    const sl = el.scrollLeft, st = el.scrollTop;
    begin(e, new Set(), (_x, _y, ev) => {
      el.scrollLeft = sl - (ev.clientX - gest!.cx);
      el.scrollTop = st - (ev.clientY - gest!.cy);
    }, { free: true, tap });
  };
  let last = { t: 0, x: 0, y: 0, id: '' };
  /** 触れる前に選んでいたもの */
  let before = { sel: ed.sel, crop: ed.crop, blur: ed.blur };
  const down = (e: PointerEvent) => {
    let t = e.target as Element;
    if (t.closest('.mn-ta') || t.closest('.mn-crop')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // スクロールバーの上は触らない
    const sr = el.getBoundingClientRect();
    if (e.clientX - sr.left > el.clientWidth || e.clientY - sr.top > el.clientHeight) return;
    if (!ed.pen) {
      // ペンシルで動かしている間と、その直後に触れた指は、手のひらとみなす（拡大と取り違えない）
      const held = [...pts.values()].some((p) => p.pointerType === 'pen');
      if (e.pointerType === 'touch' && (held || e.timeStamp - pencil.last < 500)) return e.preventDefault();
      if (!pts.size) before = { sel: ed.sel, crop: ed.crop, blur: ed.blur };
      else if (e.pointerType === 'pen' && !held) {
        // 先に手のひらが触れていたら、そちらは無かったことにする。選んでいたものも戻し、つまみを出し直してから押した所を見る
        endGesture(true);
        if (pinch?.zoom0 !== undefined) ed.commit();
        pinch = null;
        pts.clear();
        Object.assign(ed, before);
        ed.emit('sel');
        overlay();
        t = document.elementFromPoint(e.clientX, e.clientY) ?? t;
      }
    }
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (ed.editing) endText();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* 合成イベントなど */
    }
    if (ed.pen && inkDown(e)) return;
    pts.set(e.pointerId, e);
    if (pts.size === 2) {
      endGesture(true);
      const [a, b] = [...pts.values()];
      const c = ed.layer(ed.crop);
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, z, mx: (a.clientX + b.clientX) / 2, my: (a.clientY + b.clientY) / 2, zoom0: c?.kind === 'photo' ? c.adjust.zoom : undefined, rot0: c?.kind === 'photo' ? c.adjust.rot : 0, a: Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX) };
      return;
    }
    if (pts.size > 2) return;
    const hd = t.closest<HTMLElement>('[data-h]');
    if (hd?.dataset.h === 'prot') return ed.crop ? startTilt(e, ed.crop) : undefined;
    if (hd?.dataset.h === 'pt') return startPoint(e);
    if (hd) return startHandle(e, hd.dataset.h!);

    const [x, y] = at(e);
    if (ed.crop) {
      const l = ed.layer(ed.crop);
      if (l && hit(l, x, y, 0)) return startCrop(e, ed.crop);
      ed.crop = null;
      ed.emit('view');
    }
    const bl = ed.blurring;
    if (bl) {
      const eh = t.closest<HTMLElement>('[data-eh]')?.dataset.eh;
      if (eh) return startEye(e, bl, Number(eh[0]), eh[1]);
      if (hit(bl, x, y, 0)) {
        // 小さい楕円でも指でつかめるように、22px までは近い方の楕円とみなす
        const [lx, ly] = rot(x - bl.x - bl.w / 2, y - bl.y - bl.h / 2, -bl.rot);
        const near = (eyesOf(bl)?.eyes ?? [])
          .map((q, i) => ({ i, d: Math.hypot((lx + bl.w / 2 - q.x) / Math.max(q.rx, 22 / z), (ly + bl.h / 2 - q.y) / Math.max(q.ry, 22 / z)) }))
          .sort((p, q) => p.d - q.d)[0];
        if (near && near.d <= 1) return startEye(e, bl, near.i, 'm');
        // 楕円の外では、写真欄を動かさない（画面だけ動かす）
        return pan(e);
      }
      ed.blur = null;
      ed.emit('view');
    }
    const padPx = ({ mouse: 6, pen: 10 }[e.pointerType] ?? 16) / z;
    // 選んでいる手描きの線は、箱の中ならどこからでも動かせる
    const under = [...ed.page.layers].reverse().filter((l) => !l.hidden && !l.locked && hit(l, x, y, padPx, ed.sel.has(l.id)));
    const top = under.find((l) => hit(l, x, y, padPx));
    const dbl = e.timeStamp - last.t < 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 24;
    // 2 回押したときの相手は、選んでいるものが下にあればそれ（重なりの下のものも直せる）
    const target = under.find((l) => ed.sel.has(l.id)) ?? top;
    if (dbl && target && last.id === target.id) {
      last.t = 0;
      begin(e, new Set(), () => {}, { free: true, tap: () => open(target) });
      return;
    }
    last = { t: e.timeStamp, x: e.clientX, y: e.clientY, id: target?.id ?? '' };
    const add = e.shiftKey || e.metaKey || ed.multi;
    if (!top && under.length && !add) return startMove(e, () => ed.select([]));
    if (!top) {
      const keep = new Set(ed.sel);
      if (e.pointerType === 'mouse' || ed.multi)
        begin(e, new Set(), (mx, my) => {
          const g = gest!;
          marquee = { x: Math.min(g.sx, mx), y: Math.min(g.sy, my), w: Math.abs(mx - g.sx), h: Math.abs(my - g.sy) };
          const m = marquee;
          const got = ed.page.layers
            .filter((l) => !l.hidden && !l.locked)
            .filter((l) => {
              const b = aabb(l);
              return b.x < m.x + m.w && b.x + b.w > m.x && b.y < m.y + m.h && b.y + b.h > m.y;
            })
            .flatMap((l) => ed.withGroup(l.id));
          ed.select([...(add ? keep : []), ...got]);
        }, { free: true, tap: () => !add && ed.select([]) });
      else pan(e, () => ed.select([]));
      return;
    }
    if (add) {
      ed.toggle(ed.withGroup(top.id));
      if (ed.sel.has(top.id)) startMove(e);
      return;
    }
    // すでに選んでいるものの上なら、そのまま動かせる。動かさずに離したら一番上のものを選び直す
    if (under.some((l) => ed.sel.has(l.id))) {
      const others = ed.sel.size > 1 || !ed.sel.has(top.id);
      const inGroup = !!top.groupId && ed.sel.has(top.id);
      startMove(e, () => others && !inGroup && ed.select(ed.withGroup(top.id)));
      return;
    }
    ed.select(ed.withGroup(top.id));
    startMove(e);
  };
  const open = (l: Layer) => {
    if (l.kind === 'text') startText(l.id);
    else if (l.kind === 'photo') {
      ed.select([l.id]);
      if (!l.shotId) on.pickPhoto(l.id);
      else {
        ed.crop = l.id;
        ed.emit('view');
      }
    } else ed.select([l.id]);
  };
  const moveEv = (e: PointerEvent) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, e);
    if (ink) return e.pointerId === ink.id ? inkTo(e) : undefined;
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const mx = (a.clientX + b.clientX) / 2, my = (a.clientY + b.clientY) / 2;
      const c = ed.layer(ed.crop);
      if (pinch.zoom0 !== undefined && c) {
        const v = clamp((pinch.zoom0 * d) / pinch.d, 0.3, 6);
        // 広げるだけのときに傾かないように、5° ひねるまでは傾けない
        const turn = normDeg(((Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX) - pinch.a) * 180) / Math.PI);
        const r = Math.abs(turn) <= 5 ? pinch.rot0 : tilt(pinch.rot0 + turn - Math.sign(turn) * 5);
        ed.editPhoto([c.id], (q) => ({ ...q, adjust: { ...q.adjust, zoom: v, rot: r } }), true);
      } else {
        el.scrollLeft -= mx - pinch.mx;
        el.scrollTop -= my - pinch.my;
        zoomTo((pinch.z * d) / pinch.d, mx, my);
      }
      pinch.mx = mx;
      pinch.my = my;
      return;
    }
    const g = gest;
    if (!g) return;
    if (!g.on) {
      if (Math.hypot(e.clientX - g.cx, e.clientY - g.cy) < g.slop) return;
      g.on = true;
    }
    const [x, y] = at(e);
    g.move(x, y, e);
    paint();
  };
  const up = (e: PointerEvent) => {
    if (e.pointerType === 'pen') pencil.last = e.timeStamp;
    if (!pts.delete(e.pointerId)) return;
    if (ink) {
      if (e.pointerId !== ink.id) return;
      const cut = e.type === 'pointercancel';
      if (!cut) inkTo(e);
      // 途中で切られたときは、ペンシルの線だけ残す（指は、手のひらと見なされて切られることがある）
      return inkEnd(!cut || ink.type === 'pen');
    }
    if (pinch) {
      if (pts.size < 2) {
        if (pinch.zoom0 !== undefined) ed.commit();
        pinch = null;
      }
      return;
    }
    endGesture(e.type === 'pointercancel');
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', moveEv);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  cropBar.querySelector('button')!.onclick = () => {
    ed.crop = null;
    ed.emit('view');
  };
  blurBar.querySelector('button')!.onclick = () => {
    ed.blur = null;
    ed.emit('view');
  };
  el.addEventListener(
    'wheel',
    (e) => {
      const c = ed.layer(ed.crop);
      if (c?.kind === 'photo') {
        e.preventDefault();
        const v = clamp(c.adjust.zoom * Math.exp(-e.deltaY * 0.002), 0.3, 6);
        ed.editPhoto([c.id], (q) => ({ ...q, adjust: { ...q.adjust, zoom: v } }), true);
        ed.commitSoon();
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomTo(z * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
      }
    },
    { passive: false },
  );
  // Mac の Safari のトラックパッド
  let gz = 1;
  el.addEventListener('gesturestart', (e) => (e.preventDefault(), (gz = z)));
  el.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    const g = e as Event & { scale: number; clientX: number; clientY: number };
    if (!pts.size) zoomTo(gz * g.scale, g.clientX, g.clientY);
  });

  /* ---------- その場で文字を打つ ---------- */
  const styleText = (ta: HTMLTextAreaElement, l: TextLayer) => {
    const p = (l.band?.padding ?? 0) * z;
    const gut = l.bullet === 'none' ? 0 : l.size * 1.2 * z;
    Object.assign(ta.style, {
      left: `${l.x * z}px`, top: `${l.y * z}px`, width: `${l.w * z}px`, height: `${l.h * z}px`, transform: `rotate(${l.rot}deg)`,
      font: `${l.weight} ${l.size * z}px/${l.lineHeight} ${l.font}`, letterSpacing: `${l.letterSpacing * z}px`, color: l.color,
      background: l.band ? `color-mix(in srgb, ${l.band.color} ${(l.band.opacity ?? 1) * 100}%, transparent)` : 'transparent', borderRadius: `${(l.band?.radius ?? 0) * z}px`, padding: `${p}px`, textAlign: l.align,
      writingMode: l.vertical ? 'vertical-rl' : 'horizontal-tb',
    });
    if (gut) ta.style[l.vertical ? 'paddingTop' : 'paddingLeft'] = `${p + gut}px`;
  };
  const startText = (id: string) => {
    const l = ed.layer(id);
    if (l?.kind !== 'text' || l.locked) return on.locked();
    endText();
    ed.crop = null;
    ed.sel = new Set([id]);
    ed.editing = id;
    const ta = document.createElement('textarea');
    ta.className = 'mn-ta';
    ta.setAttribute('aria-label', 'テキストを打つ');
    ta.value = l.text;
    styleText(ta, l);
    ta.oninput = () => {
      ed.edit((p) => mapLayers(p, new Set([id]), (q) => (q.kind === 'text' ? fitText({ ...q, text: ta.value }) : q)), true);
      styleText(ta, ed.layer(id) as TextLayer);
    };
    ta.onblur = () => endText();
    ta.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' && !e.isComposing) endText();
    };
    ov.append(ta);
    ed.emit('sel');
    ta.focus({ preventScroll: true });
    ta.select();
  };
  const endText = () => {
    const id = ed.editing;
    if (!id) return;
    ed.editing = null;
    const ta = ov.querySelector<HTMLTextAreaElement>('.mn-ta');
    if (ta) {
      ta.onblur = null;
      ta.remove();
    }
    const l = ed.layer(id);
    // 何も打たなかった文字は残さない
    if (l?.kind === 'text' && !l.text.trim()) {
      ed.sel = new Set();
      ed.edit((p) => ({ ...p, layers: p.layers.filter((q) => q.id !== id) }));
    } else ed.commit();
  };

  /* ---------- 変わったとき ---------- */
  let shown = '';
  ed.on(() => {
    if (!ed.pen) {
      inkEnd(false);
      pencil.used = false;
    }
    const p = ed.page;
    const k = `${p.id}/${p.w}x${p.h}`;
    if (k !== shown) {
      const first = !shown;
      shown = k;
      if (!first) fit();
    }
    const ta = ov.querySelector<HTMLTextAreaElement>('.mn-ta');
    const l = ed.layer(ed.editing);
    if (ta && l?.kind === 'text') {
      if (ta.value !== l.text) ta.value = l.text;
      styleText(ta, l);
    }
    paint();
  });
  shown = `${ed.page.id}/${ed.page.w}x${ed.page.h}`;

  return {
    el, fit, startText, endText,
    zoomBy: (k) => zoomTo(z * k),
    repaint: () => {
      cache = null;
      paint();
    },
    destroy: () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      if (ink) cancelAnimationFrame(ink.raf);
    },
  };
}
