/**
 * 値を変える共通の部品: 定規の目盛り。
 * 目盛りを左右に動かして値を変える（右へ動かすと増える）。どの画面のバーもこれを使う。
 * 中に本物の input[type=range] を持つので、使う側は input・change を今までどおり受け取れる（矢印キーでも動く）。
 */
import './dial.css';

/** 1 目盛りの幅（px）。dial.css の目盛りの間隔と同じ */
const GAP = 10;
/** 動き始めるまでの遊び（px）。縦に画面を送るときに値が変わらないように */
const SLOP = 4;

/** 端から端まで動かすのに要る指の動き（px）。段が少ないものは 1 段 = 1 目盛り、多いものは細かく動かせる長さにする */
const travel = (min: number, max: number, step: number) => {
  const n = (max - min) / step;
  return n <= 40 ? n * GAP : Math.min(900, Math.max(400, n * 3));
};
const span = (i: HTMLInputElement) => travel(Number(i.min), Number(i.max), Number(i.step) || 1);
const shift = (v: number, min: number, max: number, w: number) => `${(((v - min) / (max - min)) * w).toFixed(1)}px`;

export interface DialOpts {
  min: number;
  max: number;
  step?: number;
  value?: number;
  label: string;
  /** 2 回タップで戻す値（なければ、2 回タップでは何もしない） */
  home?: number;
  off?: boolean;
}

/** attrs = 使う側が input を見つけるための属性（data-f="…" など） */
export function dialHtml(attrs: string, { min, max, step = 1, value = min, label, home, off }: DialOpts): string {
  const v = Math.min(max, Math.max(min, value));
  return `<span class="dl" style="--p:${shift(v, min, max, travel(min, max, step))}"${home == null ? '' : ` data-home="${home}" title="2回タップで元に戻す"`}><input type="range" ${attrs} min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}"${off ? ' disabled' : ''}><i></i></span>`;
}

const paint = (i: HTMLInputElement) =>
  i.closest<HTMLElement>('.dl')?.style.setProperty('--p', shift(Number(i.value), Number(i.min), Number(i.max), span(i)));

/** プログラムから値を入れる（目盛りの位置も合わせる） */
export function setDial(i: HTMLInputElement, v: number | string) {
  i.value = String(v);
  paint(i);
}

let drag: { box: HTMLElement; i: HTMLInputElement; id: number; x: number; v: number; on: boolean; from: string } | null = null;
let tap: { box: HTMLElement; t: number } | null = null;

const fire = (i: HTMLInputElement, type: 'input' | 'change') => i.dispatchEvent(new Event(type, { bubbles: true }));

document.addEventListener('input', (e) => {
  const i = e.target as HTMLInputElement;
  if (i.type === 'range') paint(i);
}, true);

document.addEventListener('pointerdown', (e) => {
  const box = (e.target as Element).closest?.<HTMLElement>('.dl');
  const i = box?.querySelector('input');
  if (!box || !i || i.disabled || drag || e.button !== 0) return;
  box.setPointerCapture(e.pointerId);
  drag = { box, i, id: e.pointerId, x: e.clientX, v: Number(i.value), on: false, from: i.value };
});

document.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { i } = drag;
  const dx = e.clientX - drag.x;
  if (!drag.on) {
    if (Math.abs(dx) < SLOP) return;
    // 遊びのぶんは値に入れない（動き始めに飛ばないように）
    drag.on = true;
    drag.x = e.clientX;
    return;
  }
  const min = Number(i.min), max = Number(i.max);
  const old = i.value;
  i.value = String(Math.min(max, Math.max(min, drag.v + (dx / span(i)) * (max - min))));
  if (i.value !== old) fire(i, 'input');
});

const end = (e: PointerEvent) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { box, i, on, from } = drag;
  drag = null;
  if (on) {
    tap = null;
    if (i.value !== from) fire(i, 'change');
    return;
  }
  if (e.type === 'pointercancel') return;
  const now = performance.now();
  if (tap?.box === box && now - tap.t < 350 && box.dataset.home != null) {
    tap = null;
    if (i.value === box.dataset.home) return;
    i.value = box.dataset.home;
    fire(i, 'input');
    fire(i, 'change');
  } else tap = { box, t: now };
};
document.addEventListener('pointerup', end);
document.addEventListener('pointercancel', end);
