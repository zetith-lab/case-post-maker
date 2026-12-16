/**
 * 画面の小さな動き（docs/spec/画面の小さな動き.md）。①②③ の画面で共通に使う。
 * CSS は motion.css（main.ts など入口で 1 回 import する）。
 */
import './motion.css';

let toastEl: HTMLElement | null = null;
let toastTimer = 0;
/** 09 トースト：上から短く知らせる。undo を渡すと「元に戻す」を付ける */
export function toast(msg: string, o: { undo?: () => void; error?: boolean; ms?: number } = {}) {
  toastEl?.remove();
  clearTimeout(toastTimer);
  const el = document.createElement('div');
  el.className = 'm-toast' + (o.error ? ' err' : '');
  el.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.textContent = msg;
  el.append(span);
  if (o.undo) {
    const b = document.createElement('button');
    b.textContent = '元に戻す';
    b.onclick = () => { o.undo!(); hide(); };
    el.append(b);
  }
  document.body.append(el);
  toastEl = el;
  requestAnimationFrame(() => el.classList.add('on'));
  const hide = () => { el.classList.remove('on'); setTimeout(() => el.remove(), 250); };
  toastTimer = window.setTimeout(hide, o.ms ?? (o.undo ? 5000 : 2200));
}

/** 12 シェイク：入力が足りない欄を左右に揺らす */
export function shake(el: HTMLElement) {
  el.classList.remove('m-shake');
  void el.offsetWidth;
  el.classList.add('m-shake', 'm-invalid');
  el.addEventListener('animationend', () => el.classList.remove('m-shake'), { once: true });
  const clear = () => { el.classList.remove('m-invalid'); el.removeEventListener('input', clear); el.removeEventListener('click', clear); };
  el.addEventListener('input', clear);
  el.addEventListener('click', clear);
  // 入力欄でないもの（ボタンなど）は少したったら赤い枠を外す
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) setTimeout(clear, 1500);
}

/** 03/05/11 ✓ などを弾ませる */
export function pop(el: HTMLElement) {
  el.classList.remove('m-pop');
  void el.offsetWidth;
  el.classList.add('m-pop');
}

/** 07 送信アニメ：処理のあいだぐるぐる、終わったら「done ✓」に変えて元に戻す */
export async function sendButton<T>(btn: HTMLButtonElement, run: () => Promise<T>, done = '保存しました'): Promise<T> {
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="m-spin" style="width:16px;height:16px;border-width:2px;display:inline-block;vertical-align:middle"></span>';
  try {
    const r = await run();
    btn.classList.add('m-sent');
    btn.innerHTML = `${done} ✓`;
    pop(btn);
    setTimeout(() => { btn.classList.remove('m-sent'); btn.innerHTML = html; btn.disabled = false; }, 1600);
    return r;
  } catch (e) {
    btn.innerHTML = html;
    btn.disabled = false;
    shake(btn);
    throw e;
  }
}

/** 04 プログレスリング：p は 0〜1 */
export function ring(p = 0) {
  const el = document.createElement('span');
  el.className = 'm-ring';
  el.style.setProperty('--p', String(p));
  return { el, set: (v: number) => el.style.setProperty('--p', String(Math.max(0, Math.min(1, v)))) };
}

/** 08 スケルトン：n 行の骨組みの HTML */
export const skeleton = (n = 3, h = 56) =>
  Array.from({ length: n }, () => `<div class="m-skel" style="height:${h}px;margin:8px 0"></div>`).join('');

/** 10 リップル：押したところから波（host には m-ripple-host を付ける） */
export function ripple(host: HTMLElement) {
  host.classList.add('m-ripple-host');
  host.addEventListener('pointerdown', (e) => {
    const r = host.getBoundingClientRect();
    const d = Math.max(r.width, r.height) * 2;
    const s = document.createElement('span');
    s.className = 'm-ripple';
    s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    host.append(s);
    s.addEventListener('animationend', () => s.remove());
  });
}

/** 02 トグルスイッチ（button role=switch） */
export const switchHtml = (id: string, on: boolean, label: string) =>
  `<button type="button" class="m-switch" role="switch" id="${id}" aria-checked="${on}" aria-label="${label}"></button>`;
export function bindSwitch(el: HTMLElement, onChange: (on: boolean) => void) {
  el.addEventListener('click', () => {
    const on = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(on));
    onChange(on);
  });
}

/** 15 ボトムシート：中身の要素を渡すと下から出す。閉じる関数を返す */
export function bottomSheet(content: HTMLElement, onClose?: () => void) {
  const back = document.createElement('div');
  back.className = 'm-sheet-back';
  const sheet = document.createElement('div');
  sheet.className = 'm-sheet';
  sheet.append(content);
  document.body.append(back, sheet);
  requestAnimationFrame(() => { back.classList.add('on'); sheet.classList.add('on'); });
  const close = () => {
    back.classList.remove('on');
    sheet.classList.remove('on');
    setTimeout(() => { back.remove(); sheet.remove(); }, 250);
    onClose?.();
  };
  back.onclick = close;
  return close;
}

/** 14 プルトゥリフレッシュ：スクロールの一番上で引っぱったら onRefresh */
export function pullToRefresh(scroller: HTMLElement, onRefresh: () => Promise<void> | void) {
  const bar = document.createElement('div');
  bar.className = 'm-pull';
  scroller.prepend(bar);
  let y0 = -1;
  scroller.addEventListener('touchstart', (e) => { y0 = scroller.scrollTop <= 0 ? e.touches[0].clientY : -1; }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (y0 < 0) return;
    const d = Math.min(70, Math.max(0, e.touches[0].clientY - y0) / 2);
    bar.style.height = `${d}px`;
    bar.textContent = d >= 50 ? '離すと読み直します' : '引っぱって読み直す';
  }, { passive: true });
  scroller.addEventListener('touchend', async () => {
    const go = parseFloat(bar.style.height) >= 50;
    y0 = -1;
    if (go) { bar.innerHTML = '<span class="m-spin"></span>'; await onRefresh(); }
    bar.style.height = '0px';
  });
}
