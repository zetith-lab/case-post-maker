/**
 * 調整画面（A2「Live」を、作るもの全部に広げたもの）。
 * 書き出す形のまま写真を並べ（比較ペア・1枚ずつは2枚、単体は1枚、経過シートは各マス）、触った写真を選んで直接動かす。
 * 最初は自動で顔の大きさ・位置をそろえて並べる。手で動かすと、選んだ写真だけが動く（ほかの写真は動かない）。
 */
import type { Ellipse } from './detect';
import type { Angle } from './classify';
import { NO_ADJUST, apply, invDelta, renderSide, scaleOf, type Adjust, type Layout, type Options, type Part, type Side } from './render';
import { cellMatrix, cellXfer } from './finish';
import { icon } from './icons';

export interface EditorCtx {
  title: string;
  sub: string;
  angle: Angle;
  /** 並べる写真。1枚目が基準 */
  cells: Side[];
  /** 写真ごとの表記（BEFORE・AFTER 6M・3M など） */
  labels: string[];
  cols: number;
  rows: number;
  /** 書き出し時の1マスの大きさ（px）と配置ルール */
  CW: number;
  CH: number;
  rule: Layout;
  /** 顔を収める範囲（マスの高さに対する比）。投稿 1 枚の上下の帯に隠れない所 */
  win?: import('./finish').Win | null;
  /** 寄る部位（部位アップのとき） */
  part?: Part | null;
  /** 普段使わない道具（パネルの id）。「ほかの調整」に折りたたむ（①） */
  fold?: string[];
  blurOn: boolean;
  colorMatch: number;
  blurSize: number;
  opts: (label: string) => Options;
  /** 表記を型のとおりに描くとき（②）。w 枚目のマスに描く。k は画面用の縮小率。渡すときは opts の labels を false にする */
  drawLabel?: (g: CanvasRenderingContext2D, w: number, k: number) => void;
  /** 色合わせの強さ（全体の設定）を保存する */
  setColorMatch: (v: number) => void;
  onDone: (r: { cells: Side[]; blurOn: boolean }) => void;
  onCancel: () => void;
}

type Which = number;
type Tab = 'tf' | 'eye' | 'color' | 'onion' | 'auto';
type Sub = 'move' | 'zoom' | 'rot';

const TABS: [Tab, string, string][] = [
  ['tf', 'sliders', '位置'],
  ['eye', 'blur', 'ぼかし'],
  ['color', 'color', '色'],
  ['onion', 'onion', '重ね'],
  ['auto', 'wand', '戻す'],
];

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));


export function openEditor(root: HTMLElement, ctx: EditorCtx) {
  const layout = ctx.rule;
  const N = ctx.cells.length;
  const labels = ctx.labels;
  const other = (w: Which): Which => (w === 0 ? (N > 1 ? 1 : 0) : 0);
  const copy = (s: Side): Side => ({
    shot: s.shot,
    adj: { lr: { ...NO_ADJUST, ...s.adj.lr }, tb: { ...NO_ADJUST, ...s.adj.tb } },
    blurs: s.blurs.map((e) => ({ ...e })),
  });
  const work = ctx.cells.map(copy);
  const color0 = ctx.colorMatch;
  let colorMatch = ctx.colorMatch;
  let blurOn = ctx.blurOn;
  let sel: Which = N > 1 ? 1 : 0;
  let tab: Tab = 'tf';
  let sub: Sub = 'zoom';
  let selBlur = -1;
  let link = true;
  /** 位置・大きさ・傾きを、選んだ写真だけでなく全部の写真に同じだけ反映する（任意。端末に覚えておく） */
  const LINK_KEY = 'aligne-ed-link-v1';
  let linkTf = N > 1 && localStorage.getItem(LINK_KEY) === '1';
  let onion = 0;
  let onionAlpha = 0.5;
  let raw = false;

  // 画面用は小さめに描く（マスが多いほど1マスを小さく）
  const k = Math.min(1, 640 / Math.max(ctx.CW * Math.min(ctx.cols, 2), ctx.CH * Math.min(ctx.rows, 2)), 900 / Math.max(ctx.CW * ctx.cols, ctx.CH * ctx.rows));
  const CW = Math.max(40, Math.round(ctx.CW * k));
  const CH = Math.max(40, Math.round(ctx.CH * k));
  const tf = (w: Which) => cellMatrix(work, w, ctx.angle, layout, CW, CH, ctx.part, ctx.win);
  const adj = (w: Which = sel): Adjust => work[w].adj[layout];
  /** いまの選んだ写真の値を覚える（一緒に動かすとき、変わった分を出すため） */
  const was = () => ({ ...adj() });
  /** 一緒に動かすとき: 選んだ写真が変わった分（移動・大きさの倍率・傾き）を、ほかの写真にも同じだけ足す */
  const follow = (b: Adjust) => {
    if (!linkTf) return;
    const a = adj();
    const r = a.zoom / (b.zoom || 1);
    const dr = (a.rot ?? 0) - (b.rot ?? 0);
    for (let w = 0; w < N; w++) {
      if (w === sel) continue;
      const o = adj(w);
      o.dx += a.dx - b.dx;
      o.dy += a.dy - b.dy;
      o.zoom = clamp(o.zoom * r, 0.3, 6);
      o.rot = clamp(Math.round(((o.rot ?? 0) + dr) * 10) / 10, -20, 20);
    }
    dirty.fill(true);
  };

  // ---------- DOM ----------
  const el = document.createElement('div');
  el.className = 'ed';
  const cellHtml = (w: Which) => `<div class="ed-cell" data-w="${w}">
      <canvas width="${CW}" height="${CH}"></canvas>
      <svg viewBox="0 0 ${CW} ${CH}"></svg>
      <span class="ed-tag sel">選択中</span><span class="ed-tag fol">${icon('link', 12)}一緒に動く</span></div>`;
  const TW = ctx.CW * ctx.cols, TH = ctx.CH * ctx.rows;
  const ratio = TW / TH;
  const tabs = TABS.filter(([t]) => N > 1 || t !== 'onion');
  el.innerHTML = `
    <header class="ed-top">
      <button class="ed-txt" data-a="cancel" aria-label="変更を捨てて閉じる">やめる</button>
      <div class="ed-title">${ctx.title}<small>${ctx.sub}</small></div>
      <button class="ed-ic" data-a="undo" aria-label="取り消す">${icon('undo')}</button>
      <button class="ed-ic" data-a="redo" aria-label="やり直す">${icon('redo')}</button>
      <button class="ed-ok" data-a="done" aria-label="変更を保存して閉じる">${icon('check', 18)}<span>完了</span></button>
    </header>
    <div class="ed-stage">
      <div class="ed-canvas" style="display:grid;grid-template-columns:repeat(${ctx.cols},minmax(0,1fr));aspect-ratio:${Math.round(TW)}/${Math.round(TH)};width:min(100cqw, calc(100cqh * ${ratio.toFixed(4)}))">
        ${work.map((_, i) => cellHtml(i)).join('')}
      </div>
      <span class="ed-badge">${icon('compare', 14)}色補正なし</span>
      <button class="ed-cmp" data-hold aria-label="押している間、色補正なしで表示">${icon('compare')}</button>
    </div>
    <div class="ed-side">
      <section class="ed-panel" data-p="tf">
        <h3 class="ed-h">${icon('sliders', 16)}位置・大きさ・傾き<span class="ed-who"></span></h3>
        <div class="ed-subs">
          <button class="ed-sub" data-sub="move" aria-label="移動">${icon('move')}<span>移動</span><small data-v="move"></small></button>
          <button class="ed-sub" data-sub="zoom" aria-label="拡大・縮小">${icon('zoom')}<span>大きさ</span><small data-v="zoom"></small></button>
          <button class="ed-sub" data-sub="rot" aria-label="傾き">${icon('rotate')}<span>傾き</span><small data-v="rot"></small></button>
        </div>
        ${N > 1 ? `<label class="ed-chip ed-toggle ed-link"><input type="checkbox" data-c="linkTf"><span>${icon('link', 16)}${N === 2 ? '前後を一緒に動かす' : '全部のマスを一緒に動かす'}</span></label>` : ''}
        <div class="ed-dial" aria-label="左右にドラッグして調整。2回タップで元に戻す">
          <span class="ed-dial-v"></span><div class="ed-ticks"></div><div class="ed-mark"></div>
        </div>
        <div class="ed-nudge">
          <button class="ed-chip" data-n="-1,0" aria-label="左へ">${icon('left')}</button>
          <button class="ed-chip" data-n="0,-1" aria-label="上へ">${icon('up')}</button>
          <button class="ed-chip" data-n="0,1" aria-label="下へ">${icon('down')}</button>
          <button class="ed-chip" data-n="1,0" aria-label="右へ">${icon('right')}</button>
        </div>
      </section>
      <section class="ed-panel" data-p="eye">
        <h3 class="ed-h">${icon('blur', 16)}目元ぼかし</h3>
        <div class="ed-chips">
          <label class="ed-chip ed-toggle"><input type="checkbox" data-c="eyeOn"><span>ぼかす</span></label>
          <button class="ed-chip" data-a="eyeAdd" aria-label="ぼかしを追加">${icon('plus', 20)}<span>追加</span></button>
          <button class="ed-chip" data-a="eyeDel" aria-label="選んだぼかしを削除">${icon('trash', 20)}<span>削除</span></button>
          <button class="ed-chip" data-a="eyeLink" aria-label="左右の目をいっしょに動かす">${icon('link', 20)}<span>左右連動</span></button>
        </div>
        <div class="ed-sl">${icon('blur', 18)}<input type="range" data-c="eyeSize" min="0.04" max="0.4" step="0.005" aria-label="ぼかしの大きさ"><small data-v="eye"></small></div>
        <div class="ed-sl"><span class="ed-sl-t">縦横</span><input type="range" data-c="eyeRatio" min="0.25" max="1.2" step="0.01" aria-label="ぼかしの縦横比（縦の長さ ÷ 横の長さ）"><small data-v="eyeRatio"></small></div>
      </section>
      <section class="ed-panel" data-p="color">
        <h3 class="ed-h">${icon('color', 16)}色合わせ</h3>
        <div class="ed-sl">${icon('color', 18)}<input type="range" data-c="color" min="0" max="2" step="0.05" aria-label="色合わせの強さ（100% で術前と術後の肌の明るさ・色がそろう）"><small data-v="color"></small></div>
        <div class="ed-chips"><button class="ed-chip wide" data-hold>${icon('compare', 20)}<span>押している間 補正なし</span></button></div>
      </section>
      <section class="ed-panel" data-p="onion">
        <h3 class="ed-h">${icon('onion', 16)}重ねて確認</h3>
        <div class="ed-chips"><label class="ed-chip ed-toggle wide"><input type="checkbox" data-c="onionOn"><span data-v="onionLabel"></span></label></div>
        <div class="ed-sl">${icon('onion', 18)}<input type="range" data-c="onion" min="0.1" max="0.9" step="0.05" aria-label="重ねる濃さ"><small data-v="onion"></small></div>
      </section>
      <section class="ed-panel" data-p="auto">
        <h3 class="ed-h">${icon('wand', 16)}自動の位置に戻す</h3>
        <p class="ed-note">手で動かした位置・大きさ・傾きを外して、アプリが最初にそろえた状態に戻します。目元ぼかしはそのまま残ります。</p>
        <div class="ed-chips">
          <button class="ed-chip wide" data-a="autoSel">${icon('wand', 20)}<span data-v="autoSel"></span></button>
          ${N > 1 ? '<button class="ed-chip wide" data-a="autoAll"><span>すべて</span></button>' : ''}
        </div>
        <div class="ed-chips"><button class="ed-chip wide" data-a="autoEye">${icon('blur', 20)}<span>この写真の目元ぼかしを自動に戻す</span></button></div>
      </section>
      <nav class="ed-tabs">${tabs.map(
        ([t, ic, lab]) => `<button class="ed-tab" data-tab="${t}">${icon(ic, 24)}<span>${lab}</span></button>`,
      ).join('')}</nav>
    </div>`;
  root.replaceChildren(el);

  const q = <T extends Element = HTMLElement>(s: string) => el.querySelector(s) as T;
  const qa = <T extends Element = HTMLElement>(s: string) => [...el.querySelectorAll(s)] as T[];
  const cells = work.map((_, w) => {
    const box = q(`.ed-cell[data-w="${w}"]`);
    const cv = box.querySelector('canvas')!;
    return { box, cv, g: cv.getContext('2d')!, svg: box.querySelector('svg')! as SVGSVGElement };
  });
  if (N === 1) q('[data-p="onion"]').remove();
  // 普段使わない道具は「ほかの調整」に折りたたむ
  const foldIn = (ctx.fold ?? []).map((id) => el.querySelector<HTMLElement>(`.ed-panel[data-p="${id}"]`)).filter((x): x is HTMLElement => !!x);
  const more = foldIn.length ? document.createElement('details') : null;
  if (more) {
    more.className = 'ed-more';
    more.innerHTML = `<summary>ほかの調整<small>${foldIn.map((x) => x.querySelector('.ed-h')?.textContent?.trim()).join('・')}</small></summary>`;
    foldIn[0].before(more);
    more.append(...foldIn);
  }
  const canvasBox = q('.ed-canvas');
  const dial = q('.ed-dial');
  const ticks = q('.ed-ticks');

  // ---------- 履歴（取り消し・やり直し） ----------
  const snap = () => JSON.stringify(work.map((s) => ({ adj: s.adj, blurs: s.blurs })));
  const hist = [snap()];
  let hi = 0;
  const commit = () => {
    const s = snap();
    if (s === hist[hi]) return;
    hist.splice(hi + 1);
    hist.push(s);
    hi = hist.length - 1;
    redraw();
  };
  const restore = (s: string) => {
    const o = JSON.parse(s) as { adj: Side['adj']; blurs: Side['blurs'] }[];
    o.forEach((x, i) => {
      work[i].adj = x.adj;
      work[i].blurs = x.blurs;
    });
    selBlur = -1;
    redraw();
  };

  // ---------- 描画 ----------
  const dirty = work.map(() => true);
  let raf = 0;
  /** w を変えたら、描き直しが必要な枠に印を付ける */
  const redraw = (w?: Which) => {
    if (w === undefined || w === 0 || onion) dirty.fill(true);
    else dirty[w] = true;
    if (!raf) raf = requestAnimationFrame(draw);
  };
  const render = (w: Which) => {
    const { g, svg } = cells[w];
    const strength = raw ? 0 : colorMatch;
    const o: Options = { ...ctx.opts(labels[w] ?? ''), blurOn, colorMatch: strength };
    if (o.border) o.border = { ...o.border, width: o.border.width * k };
    const M = tf(w);
    g.globalAlpha = 1;
    g.clearRect(0, 0, CW, CH);
    g.drawImage(renderSide(work[w], M, CW, CH, cellXfer(work, w, strength), o, labels[w] ?? '', layout), 0, 0);
    ctx.drawLabel?.(g, w, k);
    if (onion && w === sel && N > 1) {
      const ow = other(w);
      g.globalAlpha = onionAlpha;
      g.drawImage(renderSide(work[ow], tf(ow), CW, CH, cellXfer(work, ow, strength), { ...o, blurOn: false, labels: false, border: null }, '', layout), 0, 0);
      g.globalAlpha = 1;
    }
    // 投稿の帯の位置の目安（画面だけ。書き出しには入らない）
    if (ctx.win) {
      const y0 = ctx.win.y * CH, y1 = (ctx.win.y + ctx.win.h) * CH;
      g.save();
      g.fillStyle = 'rgba(28,40,90,.30)';
      g.fillRect(0, 0, CW, y0);
      g.fillRect(0, y1, CW, CH - y1);
      g.strokeStyle = 'rgba(255,255,255,.75)';
      g.lineWidth = Math.max(1, CW / 300);
      g.setLineDash([CW / 60, CW / 90]);
      g.beginPath();
      if (y0 > 0) (g.moveTo(0, y0), g.lineTo(CW, y0));
      if (y1 < CH) (g.moveTo(0, y1), g.lineTo(CW, y1));
      g.stroke();
      g.restore();
    }
    // ぼかしの枠（目元を開いている時だけ、選んだ写真に出す）
    if (tab === 'eye' && w === sel) {
      const s = scaleOf(M);
      svg.innerHTML = work[w].blurs
        .map((e, i) => {
          const c = apply(M, e.cx, e.cy);
          const on = i === selBlur;
          return `<ellipse cx="${c.x}" cy="${c.y}" rx="${e.rx * s * ctx.blurSize}" ry="${e.ry * s * ctx.blurSize}"
            fill="none" stroke="${on ? '#E5B567' : 'rgba(255,255,255,.85)'}" stroke-width="${on ? 3 : 2}" ${on ? '' : 'stroke-dasharray="6 5"'}/>`;
        })
        .join('');
    } else svg.innerHTML = '';
  };
  const draw = () => {
    raf = 0;
    for (let w = 0; w < N; w++) {
      if (dirty[w]) {
        render(w);
        dirty[w] = false;
      }
    }
    sync();
  };

  /** ボタン・数値の表示を今の状態に合わせる */
  const sync = () => {
    const a = adj();
    const vals: Record<Sub, string> = {
      move: `${Math.round(a.dx * 100)}, ${Math.round(a.dy * 100)}`,
      zoom: `${Math.round(a.zoom * 100)}%`,
      rot: `${(a.rot ?? 0).toFixed(1)}°`,
    };
    for (const s of ['move', 'zoom', 'rot'] as Sub[]) q(`[data-v="${s}"]`).textContent = vals[s];
    qa('.ed-sub').forEach((b) => b.classList.toggle('on', b.dataset.sub === sub));
    dial.hidden = sub === 'move';
    q('.ed-nudge').hidden = sub !== 'move';
    q('.ed-dial-v').textContent = sub === 'move' ? '' : vals[sub];
    ticks.style.backgroundPositionX = `${sub === 'zoom' ? Math.log(a.zoom) * 300 : (a.rot ?? 0) * 20}px`;
    q('.ed-who').textContent = N === 1 ? '' : linkTf ? `${labels[sel] ?? ''}（ほかも一緒に動く）` : labels[sel] ?? '';
    q<HTMLButtonElement>('[data-a="undo"]').disabled = hi === 0;
    q<HTMLButtonElement>('[data-a="redo"]').disabled = hi >= hist.length - 1;
    cells.forEach((c, w) => {
      c.box.classList.toggle('on', w === sel && N > 1);
      c.box.classList.toggle('follow', linkTf && w !== sel && tab === 'tf');
    });
    qa('.ed-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    qa('.ed-panel').forEach((s) => s.classList.toggle('on', s.dataset.p === tab));
    // 目元
    q<HTMLInputElement>('[data-c="eyeOn"]').checked = blurOn;
    q<HTMLButtonElement>('[data-a="eyeDel"]').disabled = selBlur < 0;
    q('[data-a="eyeLink"]').setAttribute('aria-pressed', String(link));
    const bl = work[sel].blurs;
    const target = selBlur >= 0 ? bl[selBlur] : bl[0];
    const eyeSize = q<HTMLInputElement>('[data-c="eyeSize"]');
    const faceW = work[sel].shot.a.faceW || 1;
    eyeSize.disabled = !target || (selBlur < 0 && !link);
    if (target && document.activeElement !== eyeSize) eyeSize.value = String(target.rx / faceW);
    q('[data-v="eye"]').textContent = target ? `${Math.round((target.rx / faceW) * 100)}` : '—';
    const eyeRatio = q<HTMLInputElement>('[data-c="eyeRatio"]');
    eyeRatio.disabled = eyeSize.disabled;
    const ratio = target ? target.ry / Math.max(1e-6, target.rx) : 0.6;
    if (target && document.activeElement !== eyeRatio) eyeRatio.value = String(ratio);
    q('[data-v="eyeRatio"]').textContent = target ? `${Math.round(ratio * 100)}%` : '—';
    // 色
    q<HTMLInputElement>('[data-c="color"]').value = String(colorMatch);
    q('[data-v="color"]').textContent = `${Math.round(colorMatch * 100)}%`;
    el.classList.toggle('raw', raw);
    qa('[data-hold]').forEach((b) => b.classList.toggle('on', raw));
    // 重ね
    if (N > 1) {
      q<HTMLInputElement>('[data-c="onionOn"]').checked = onion > 0;
      q('[data-v="onionLabel"]').textContent = `${labels[sel] || '選んだ写真'}に${labels[other(sel)] || 'もう一方'}を重ねる`;
      q<HTMLInputElement>('[data-c="onion"]').value = String(onionAlpha);
      q<HTMLInputElement>('[data-c="onion"]').disabled = !onion;
      q('[data-v="onion"]').textContent = `${Math.round(onionAlpha * 100)}%`;
    }
    q('[data-v="autoSel"]').textContent = N === 1 ? 'この写真' : labels[sel] || 'この写真';
  };

  const select = (w: Which) => {
    if (w === sel) return;
    sel = w;
    selBlur = -1;
    redraw();
  };

  // ---------- 写真の上の操作 ----------
  const toCell = (w: Which, x: number, y: number) => {
    const r = cells[w].cv.getBoundingClientRect();
    return { x: ((x - r.left) / r.width) * CW, y: ((y - r.top) / r.height) * CH };
  };
  const pxScale = () => CW / cells[sel].cv.getBoundingClientRect().width;
  const hit = (pt: { x: number; y: number }) => {
    const M = tf(sel);
    const s = scaleOf(M);
    const bl = work[sel].blurs;
    for (let i = bl.length - 1; i >= 0; i--) {
      const e = bl[i];
      const c = apply(M, e.cx, e.cy);
      const rx = Math.max(22, e.rx * s * ctx.blurSize);
      const ry = Math.max(22, e.ry * s * ctx.blurSize);
      const dx = (pt.x - c.x) / rx;
      const dy = (pt.y - c.y) / ry;
      if (dx * dx + dy * dy <= 1) return i;
    }
    return -1;
  };
  /** 動かす対象のぼかし（左右連動なら全部） */
  const blurTargets = (i: number) => (link ? work[sel].blurs.map((_, j) => j) : [i]);

  const pts = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; ang: number; zoom: number; rot: number; r: { rx: number; ry: number }[] } | null = null;
  let moved = false;
  let downBlur = -1;
  const two = () => {
    const [a, b] = [...pts.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), ang: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI };
  };
  canvasBox.onpointerdown = (ev) => {
    if (pts.size === 0) {
      const box = (ev.target as Element).closest<HTMLElement>('.ed-cell');
      if (box) select(Number(box.dataset.w));
    }
    canvasBox.setPointerCapture(ev.pointerId);
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pts.size === 1) {
      moved = false;
      downBlur = tab === 'eye' ? hit(toCell(sel, ev.clientX, ev.clientY)) : -1;
      if (downBlur >= 0) selBlur = downBlur;
      redraw(sel);
    } else if (pts.size === 2) {
      const t = two();
      const bl = work[sel].blurs;
      pinch = { ...t, zoom: adj().zoom, rot: adj().rot ?? 0, r: bl.map((e) => ({ rx: e.rx, ry: e.ry })) };
      downBlur = -1;
    }
  };
  canvasBox.onpointermove = (ev) => {
    const prev = pts.get(ev.pointerId);
    if (!prev) return;
    const cur = { x: ev.clientX, y: ev.clientY };
    pts.set(ev.pointerId, cur);
    if (pts.size === 2 && pinch) {
      const t = two();
      const r = t.d / Math.max(1, pinch.d);
      if (tab === 'eye' && selBlur >= 0) {
        for (const j of blurTargets(selBlur)) {
          const e = work[sel].blurs[j];
          e.rx = pinch.r[j].rx * r;
          e.ry = pinch.r[j].ry * r;
        }
      } else {
        const b = was();
        adj().zoom = clamp(pinch.zoom * r, 0.3, 6);
        let da = t.ang - pinch.ang;
        if (da > 180) da -= 360;
        if (da < -180) da += 360;
        adj().rot = clamp(Math.round((pinch.rot + da) * 10) / 10, -20, 20);
        follow(b);
      }
      moved = true;
      redraw(sel);
      return;
    }
    if (pts.size !== 1) return;
    const sc = pxScale();
    const dx = (cur.x - prev.x) * sc;
    const dy = (cur.y - prev.y) * sc;
    if (Math.abs(dx) + Math.abs(dy) > 0.5) moved = true;
    if (downBlur >= 0) {
      const d = invDelta(tf(sel), dx, dy);
      for (const j of blurTargets(downBlur)) {
        work[sel].blurs[j].cx += d.x;
        work[sel].blurs[j].cy += d.y;
      }
    } else {
      const b = was();
      adj().dx += dx / CW;
      adj().dy += dy / CH;
      follow(b);
    }
    redraw(sel);
  };
  const up = (ev: PointerEvent) => {
    if (!pts.delete(ev.pointerId)) return;
    if (pts.size < 2) pinch = null;
    if (pts.size === 0) {
      if (moved) commit();
      else if (tab === 'eye' && downBlur < 0) selBlur = -1;
      downBlur = -1;
      redraw(sel);
    }
  };
  canvasBox.onpointerup = up;
  canvasBox.onpointercancel = up;

  // ---------- ダイヤル（拡大・傾き） ----------
  let dialStart: { x: number; v: number } | null = null;
  let lastTap = 0;
  dial.onpointerdown = (ev) => {
    dial.setPointerCapture(ev.pointerId);
    dialStart = { x: ev.clientX, v: sub === 'zoom' ? adj().zoom : adj().rot ?? 0 };
    moved = false;
  };
  dial.onpointermove = (ev) => {
    if (!dialStart) return;
    const dx = ev.clientX - dialStart.x;
    if (Math.abs(dx) > 2) moved = true;
    const b = was();
    if (sub === 'zoom') adj().zoom = clamp(dialStart.v * Math.exp(dx * 0.003), 0.3, 6);
    else adj().rot = clamp(Math.round((dialStart.v + dx * 0.05) * 10) / 10, -20, 20);
    follow(b);
    redraw(sel);
  };
  dial.onpointerup = dial.onpointercancel = () => {
    if (!dialStart) return;
    dialStart = null;
    const now = performance.now();
    // 2回タップで元の値に戻す
    if (!moved && now - lastTap < 350) {
      const b = was();
      if (sub === 'zoom') adj().zoom = 1;
      else adj().rot = 0;
      follow(b);
      lastTap = 0;
    } else lastTap = moved ? 0 : now;
    commit();
    redraw(sel);
  };

  // ---------- ボタン ----------
  let subTap = 0;
  qa<HTMLButtonElement>('.ed-sub').forEach((b) => {
    b.onclick = () => {
      const s = b.dataset.sub as Sub;
      const now = performance.now();
      // 選んでいる項目をもう一度すばやく押すと、その値だけ元に戻す
      if (s === sub && now - subTap < 350) {
        const a = adj();
        const b = was();
        if (s === 'move') (a.dx = 0), (a.dy = 0);
        else if (s === 'zoom') a.zoom = 1;
        else a.rot = 0;
        follow(b);
        commit();
        subTap = 0;
      } else subTap = now;
      sub = s;
      redraw(sel);
    };
  });
  qa<HTMLButtonElement>('[data-n]').forEach((b) => {
    b.onclick = () => {
      const [x, y] = b.dataset.n!.split(',').map(Number);
      const w0 = was();
      adj().dx += x * 0.005;
      adj().dy += y * 0.005;
      follow(w0);
      commit();
      redraw(sel);
    };
  });
  qa<HTMLButtonElement>('.ed-tab').forEach((b) => {
    b.onclick = () => {
      tab = b.dataset.tab as Tab;
      selBlur = -1;
      if (more && foldIn.some((x) => x.dataset.p === tab)) more.open = true;
      redraw();
    };
  });
  // iPad 横では全部のパネルが見えている。触ったパネルを「いま使っている道具」にする
  qa<HTMLElement>('.ed-panel').forEach((s) => {
    s.addEventListener('pointerdown', () => {
      const t = s.dataset.p as Tab;
      if (t !== tab) {
        tab = t;
        redraw();
      }
    });
  });

  const hold = (on: boolean) => {
    if (raw === on) return;
    raw = on;
    redraw();
  };
  qa<HTMLButtonElement>('[data-hold]').forEach((b) => {
    b.onpointerdown = (e) => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      hold(true);
    };
    b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => hold(false);
    b.oncontextmenu = (e) => e.preventDefault();
  });

  const linkIn = el.querySelector<HTMLInputElement>('[data-c="linkTf"]');
  if (linkIn) {
    linkIn.checked = linkTf;
    linkIn.onchange = () => {
      linkTf = linkIn.checked;
      localStorage.setItem(LINK_KEY, linkTf ? '1' : '0');
      redraw();
    };
  }
  q<HTMLInputElement>('[data-c="eyeOn"]').onchange = (e) => {
    blurOn = (e.target as HTMLInputElement).checked;
    redraw();
  };
  q('[data-a="eyeAdd"]').onclick = () => {
    const M = tf(sel);
    const det = M[0] * M[3] - M[1] * M[2];
    const qx = CW / 2 - M[4];
    const qy = CH * 0.4 - M[5];
    const fw2 = work[sel].shot.a.faceW;
    const e: Ellipse = { cx: (M[3] * qx - M[2] * qy) / det, cy: (-M[1] * qx + M[0] * qy) / det, rx: fw2 * 0.16, ry: fw2 * 0.096 };
    work[sel].blurs.push(e);
    selBlur = work[sel].blurs.length - 1;
    link = false;
    blurOn = true;
    commit();
  };
  q('[data-a="eyeDel"]').onclick = () => {
    if (selBlur < 0) return;
    work[sel].blurs.splice(selBlur, 1);
    selBlur = -1;
    commit();
  };
  q('[data-a="eyeLink"]').onclick = () => {
    link = !link;
    redraw(sel);
  };
  const eyeSize = q<HTMLInputElement>('[data-c="eyeSize"]');
  eyeSize.oninput = () => {
    const bl = work[sel].blurs;
    if (!bl.length) return;
    const rx = Number(eyeSize.value) * (work[sel].shot.a.faceW || 1);
    const idx = selBlur >= 0 ? blurTargets(selBlur) : link ? bl.map((_, j) => j) : [];
    for (const j of idx) {
      const e = bl[j];
      const ratio = e.ry / Math.max(1e-6, e.rx);
      e.rx = rx;
      e.ry = rx * ratio;
    }
    redraw(sel);
  };
  eyeSize.onchange = commit;
  // 縦横比: 横の長さはそのままで、縦の長さを変える（細長い楕円〜丸に近い楕円）
  const eyeRatio = q<HTMLInputElement>('[data-c="eyeRatio"]');
  eyeRatio.oninput = () => {
    const bl = work[sel].blurs;
    if (!bl.length) return;
    const idx = selBlur >= 0 ? blurTargets(selBlur) : link ? bl.map((_, j) => j) : [];
    for (const j of idx) bl[j].ry = bl[j].rx * Number(eyeRatio.value);
    redraw(sel);
  };
  eyeRatio.onchange = commit;

  const colorIn = q<HTMLInputElement>('[data-c="color"]');
  colorIn.oninput = () => {
    colorMatch = Number(colorIn.value);
    redraw();
  };
  colorIn.onchange = () => ctx.setColorMatch(colorMatch);

  if (N > 1) {
    q<HTMLInputElement>('[data-c="onionOn"]').onchange = (e) => {
      onion = (e.target as HTMLInputElement).checked ? 1 : 0;
      redraw();
    };
    const onionIn = q<HTMLInputElement>('[data-c="onion"]');
    onionIn.oninput = () => {
      onionAlpha = Number(onionIn.value);
      redraw();
    };
  }

  const reset = (w: Which) => {
    // 手で直した目元ぼかしは消さない（位置だけ直したいときに、目が出てしまわないように）
    work[w].adj[layout] = { ...NO_ADJUST };
  };
  q('[data-a="autoSel"]').onclick = () => {
    reset(sel);
    commit();
  };
  q('[data-a="autoEye"]').onclick = () => {
    work[sel].blurs = work[sel].shot.a.eyes.map((e) => ({ ...e }));
    selBlur = -1;
    commit();
  };
  if (N > 1)
    q('[data-a="autoAll"]').onclick = () => {
      work.forEach((_, i) => reset(i));
      commit();
    };

  q('[data-a="undo"]').onclick = () => {
    if (hi > 0) restore(hist[--hi]);
  };
  q('[data-a="redo"]').onclick = () => {
    if (hi < hist.length - 1) restore(hist[++hi]);
  };
  q('[data-a="cancel"]').onclick = () => {
    if (colorMatch !== color0) ctx.setColorMatch(color0);
    ctx.onCancel();
  };
  q('[data-a="done"]').onclick = () => {
    if (colorMatch !== color0) ctx.setColorMatch(colorMatch);
    ctx.onDone({ cells: work, blurOn });
  };

  draw();
}
