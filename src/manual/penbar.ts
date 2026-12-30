/** ③ のペン: 選んだ設定（この端末に覚える）と、描いている間に下へ出す帯 */
import type { PenEnd, PenKind, PenLayer, PenStyle } from '../doc/types';
import { esc, h, ic } from './dom';
import { clamp, isLight } from './ops';
import type { Ed } from './state';
import { dialHtml } from '../ui/dial';
import './penbar.css';

export const PEN_NAME: Record<PenKind, string> = { ball: 'ボールペン', pencil: '鉛筆', marker: '蛍光ペン' };
export const PEN_COLORS = ['#111111', '#ffffff', '#d94a3d', '#3b6fd4', '#ffd400', '#ff7eb6', '#4fb57c', '#e5b567'];
/** 透けない蛍光ペン = マーカー */
export const MARKER_SEE = 0.4;
export const SMOOTH: [PenStyle['smooth'], string][] = [[0, 'なし'], [1, '弱'], [2, '中'], [3, '強']];
const svg = (d: string) => `<svg width="30" height="16" viewBox="0 0 30 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const DASH: [PenStyle['dash'], string, string][] = [
  ['solid', svg('<path d="M3 8h24"/>'), '実線'], ['dash', svg('<path d="M3 8h5M12.500 8h5M22 8h5"/>'), '破線'], ['dot', svg('<path d="M4 8h.01M11.300 8h.01M18.600 8h.01M26 8h.01" stroke-width="3"/>'), '点線'],
];
const END: [PenEnd, string, string][] = [
  ['none', '<path d="M3 8h24"/>', 'なし'], ['arrow', '<path d="M3 8h20"/><path d="M27 8l-7-4v8z" fill="currentColor"/>', '矢印'], ['round', '<path d="M3 8h18"/><circle cx="23" cy="8" r="3.500" fill="currentColor"/>', '丸'], ['bar', '<path d="M3 8h23M26 3v10"/>', '横棒'],
];
export const END_R: [PenEnd, string, string][] = END.map(([k, d, t]) => [k, svg(d), t]);
export const END_L: [PenEnd, string, string][] = END.map(([k, d, t]) => [k, svg(`<g transform="matrix(-1 0 0 1 30 0)">${d}</g>`), t]);
export const maxWidth = (pen: PenKind) => (pen === 'marker' ? 160 : 60);

type Look = { color: string; width: number; opacity: number };
interface Memo { style: Omit<PenStyle, 'color' | 'width'>; by: Record<PenKind, Look> }
const KEY = 'aligne-manual-pen-v1';
const first = (): Memo => ({
  style: { pen: 'ball', smooth: 2, dash: 'solid', start: 'none', end: 'none' },
  by: { ball: { color: '#111111', width: 8, opacity: 1 }, pencil: { color: '#111111', width: 6, opacity: 1 }, marker: { color: '#ffd400', width: 44, opacity: MARKER_SEE } },
});
/** 覚えた設定。壊れた値・知らない値は初めの設定に戻す */
function load(): Memo {
  const m = first();
  try {
    const x = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    const s = x?.style ?? {}, ends = END.map(([k]) => k);
    if (s.pen in PEN_NAME) m.style.pen = s.pen;
    if ([0, 1, 2, 3].includes(s.smooth)) m.style.smooth = s.smooth;
    if (DASH.some(([k]) => k === s.dash)) m.style.dash = s.dash;
    if (ends.includes(s.start)) m.style.start = s.start;
    if (ends.includes(s.end)) m.style.end = s.end;
    for (const k of Object.keys(m.by) as PenKind[]) {
      const l = x?.by?.[k] ?? {};
      if (/^#[0-9a-f]{6}$/i.test(l.color)) m.by[k].color = l.color;
      if (Number.isFinite(l.width)) m.by[k].width = clamp(l.width, 1, maxWidth(k));
      if (Number.isFinite(l.opacity)) m.by[k].opacity = clamp(l.opacity, 0.05, 1);
    }
  } catch {
    /* 初めの設定で始める */
  }
  return m;
}

export interface PenBar {
  start(): void;
  /** 描くのをやめる。pick = 描いた線を選んだ状態にする */
  stop(pick?: boolean): void;
  undo(): void;
}

export function makePenBar(ed: Ed, host: HTMLElement): PenBar {
  const memo = load();
  let bar: HTMLElement | null = null;
  let more = false;
  /** 今回描いた線。doc = その線を足した直後の作品 */
  const alive = () => ed.strokes.filter((s) => ed.layer(s.id));
  /** 太さは 1080 幅のページでの値で覚える */
  const k = () => Math.min(ed.page.w, ed.page.h) / 1080;
  const tell = () => {
    const l = memo.by[memo.style.pen];
    ed.pen = { ...memo.style, color: l.color, width: l.width * k(), opacity: l.opacity };
    try {
      localStorage.setItem(KEY, JSON.stringify(memo));
    } catch {
      /* 覚えられなくても動く */
    }
  };
  const seg = (label: string, f: string, now: unknown, opts: readonly (readonly [unknown, string, string?])[]) =>
    `<div class="mn-seg" role="group" aria-label="${label}">${opts.map(([v, t, tip]) => `<button class="${v === now ? 'on' : ''}" aria-pressed="${v === now}" data-p="${f}" data-v='${JSON.stringify(v)}' ${tip ? `aria-label="${tip}" title="${tip}"` : ''}>${t}</button>`).join('')}</div>`;
  const range = (label: string, f: string, v: number, min: number, max: number, unit = '') =>
    `<label class="mn-pr"><span>${label}</span>${dialHtml(`data-p="${f}"`, { min, max, value: v, label })}<output>${v}${unit}</output></label>`;
  const paint = () => {
    if (!bar) return;
    const s = memo.style, l = memo.by[s.pen], mk = s.pen === 'marker';
    const own = !PEN_COLORS.includes(l.color);
    // 押したボタンを作り直すので、キーボードの位置を戻す
    const at = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.mn-penbar [data-p]');
    const back = at && `[data-p="${at.dataset.p}"]${at.dataset.v ? `[data-v='${at.dataset.v}']` : ''}`;
    bar.innerHTML = `
      <div class="mn-pl">${seg('ペンの種類', 'pen', s.pen, (Object.keys(PEN_NAME) as PenKind[]).map((p) => [p, PEN_NAME[p]] as const))}
        <div class="mn-pg1"><span>補正</span>${seg('補正の強さ', 'smooth', s.smooth, SMOOTH)}</div>
        ${mk ? seg('透け方', 'opacity', l.opacity, [[MARKER_SEE, '蛍光 40%'], [1, 'マーカー 100%']]) : `<button class="mn-chip ${more ? 'on' : ''}" data-x="more" aria-expanded="${more}">線の形 ${(DASH.find(([d]) => d === s.dash) ?? DASH[0])[1]}</button>`}
        <span class="mn-pe"><button class="mn-chip" data-x="undo" ${alive().length ? '' : 'disabled'}>${ic('undo', 18)}1本戻す</button><button class="mn-chip ok" data-x="done">${ic('check', 18)}完了</button></span></div>
      ${more && !mk ? `<div class="mn-pl"><div class="mn-pg1"><span>線種</span>${seg('線種', 'dash', s.dash, DASH)}</div><div class="mn-pg1"><span>始まり</span>${seg('始まりの形', 'start', s.start, END_L)}</div><div class="mn-pg1"><span>終わり</span>${seg('終わりの形', 'end', s.end, END_R)}</div></div>` : ''}
      <div class="mn-pl"><div class="mn-sws" role="group" aria-label="ペンの色">${PEN_COLORS.map((c) => `<button class="mn-sw ${c === l.color ? 'on' : ''}" style="background:${c}" data-p="color" data-v='"${c}"' aria-label="色 ${c}" aria-pressed="${c === l.color}"></button>`).join('')}
        <label class="mn-sw pick ${own ? 'on' : ''}" style="${own ? `background:${esc(l.color)};color:${isLight(l.color) ? '#111' : '#fff'}` : ''}" title="ほかの色">${own ? '' : ic('plus', 14)}<input type="color" data-p="color" value="${esc(l.color)}" aria-label="ほかの色"></label></div>
        ${range('太さ', 'width', Math.round(l.width), 1, maxWidth(s.pen))}${range('透明度', 'opacity', Math.round(l.opacity * 100), 5, 100, '%')}</div>`;
    if (back) bar.querySelector<HTMLElement>(back)?.focus({ preventScroll: true });
  };
  const set = (f: string, v: unknown) => {
    const l = memo.by[memo.style.pen];
    if (f === 'color') l.color = String(v);
    else if (f === 'width') l.width = Number(v);
    else if (f === 'opacity') l.opacity = Number(v);
    else Object.assign(memo.style, { [f]: v });
    tell();
  };
  const bind = (b: HTMLElement) => {
    b.addEventListener('click', (e) => {
      const t = (e.target as Element).closest<HTMLElement>('button');
      if (!t) return;
      if (t.dataset.x === 'done') return api.stop(true);
      if (t.dataset.x === 'undo') return api.undo();
      if (t.dataset.x === 'more') more = !more;
      else set(t.dataset.p!, JSON.parse(t.dataset.v!));
      paint();
    });
    b.addEventListener('input', (e) => {
      const i = e.target as HTMLInputElement;
      const f = i.dataset.p!;
      set(f, i.type === 'color' ? i.value : f === 'opacity' ? Number(i.value) / 100 : Number(i.value));
      const o = i.closest('.mn-pr')?.querySelector('output');
      if (o) o.textContent = `${i.value}${f === 'opacity' ? '%' : ''}`;
    });
    b.addEventListener('change', paint);
  };
  // 描いている間も、下の帯のぶんだけ絵の場所を狭くする（帯に隠れて描けない所を作らない）
  const ro = new ResizeObserver(() => bar && host.style.setProperty('--pen-h', `${bar.offsetHeight}px`));
  const close = () => {
    if (!bar) return;
    ro.disconnect();
    bar.remove();
    bar = null;
    host.classList.remove('pen');
    host.closest('.mn')?.classList.remove('penning');
  };
  const api: PenBar = {
    start: () => {
      if (bar) return;
      ed.strokes = [];
      ed.sel = new Set();
      ed.crop = null;
      ed.blur = null;
      tell();
      bar = h('<div class="mn-penbar" role="toolbar" aria-label="ペン"></div>');
      bind(bar);
      paint();
      host.append(bar);
      host.classList.add('pen');
      host.closest('.mn')?.classList.add('penning');
      ro.observe(bar);
      ed.emit('sel');
    },
    stop: (pick = false) => {
      if (!ed.pen) return;
      const ids = alive().map((s) => s.id);
      ed.pen = null;
      if (pick) ed.select(ids);
      else ed.emit('view');
    },
    undo: () => {
      const last = alive().pop();
      if (!last) return;
      if (ed.doc === last.doc) return ed.undo();
      // 描いたあとに別の操作をしていたら、その線だけを消す
      ed.edit((p) => ({ ...p, layers: p.layers.filter((l) => l.id !== last.id) }));
    },
  };
  let page = '';
  ed.on((c) => {
    if (!ed.pen) return close();
    if (c === 'live') return;
    // ページを移ったら、まとまりも分ける。大きさが違うページでは太さも合わせる
    const now = `${ed.page.id}/${ed.page.w}x${ed.page.h}`;
    if (page !== now) {
      page = now;
      tell();
    }
    const u = bar?.querySelector<HTMLButtonElement>('[data-x="undo"]');
    if (u) u.disabled = !alive().length;
  });
  return api;
}

/** 描き終わった線を足す。続けて描いた線は、1 つのまとまりにする */
export function addStroke(ed: Ed, l: PenLayer): void {
  const mates = ed.strokes.filter((s) => ed.layer(s.id)).map((s) => s.id);
  const g = mates.map((i) => ed.layer(i)?.groupId).find(Boolean) ?? (mates.length ? l.id : undefined);
  ed.edit((p) => ({ ...p, layers: [...p.layers.map((q) => (mates.includes(q.id) ? { ...q, groupId: g } : q)), g ? { ...l, groupId: g } : l] }));
  ed.strokes = [...ed.strokes, { id: l.id, doc: ed.doc }];
  ed.emit('view');
}
