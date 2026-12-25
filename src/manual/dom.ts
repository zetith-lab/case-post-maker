/** 画面の小さな部品（今のアプリの h / esc / toast と同じ役目） */
import { icon as appIcon } from '../icons';

export const h = <T extends HTMLElement = HTMLElement>(html: string): T => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as T;
};
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** ③ だけで使うアイコン（icons.ts に無いもの） */
const X: Record<string, string> = {
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  round: '<rect x="4" y="6" width="16" height="12" rx="4.5"/>',
  ellipse: '<circle cx="12" cy="12" r="8"/>',
  triangle: '<path d="M12 5l8.500 14h-17z"/>',
  note: '<rect x="3.5" y="4" width="13" height="7" rx="1.500"/><path d="M13 11l6 8.500"/>',
  line: '<path d="M4 12h16"/>',
  arrow: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  curve: '<path d="M4 18C7 3 17 3 20 18"/>',
  flip: '<path d="M12 3v18"/><path d="M9 7L3 17h6zM15 7l6 10h-6z"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  pen: '<path d="M4 20l1.200-4.800L16 4.400a2 2 0 0 1 2.800 0l.8.8a2 2 0 0 1 0 2.800L8.800 18.800zM14 6.500l3.500 3.500"/>',
  shapes: '<rect x="3.5" y="3.5" width="10" height="10" rx="1.5"/><circle cx="15.5" cy="15.5" r="5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16M9.5 5.9A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6 7.8A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.200-1.100"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.600-1.700"/>',
  talk: '<path d="M4 5h16v11H10l-5 4v-4H4zM8 9h8M8 12.500h5"/>',
  grip: '<path d="M5 9h14M5 15h14"/>',
  front: '<path d="M12 20V9M7 13l5-5 5 5M4 4h16"/>',
  toBack: '<path d="M12 4v11M7 11l5 5 5-5M4 20h16"/>',
  group: '<rect x="4" y="4" width="9" height="9" rx="1"/><rect x="11" y="11" width="9" height="9" rx="1"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  side: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  page: '<rect x="5" y="3" width="14" height="18" rx="2"/>',
  alL: '<path d="M4 3v18"/><rect x="7" y="6" width="12" height="4"/><rect x="7" y="14" width="7" height="4"/>',
  alC: '<path d="M12 3v18"/><rect x="5" y="6" width="14" height="4"/><rect x="8" y="14" width="8" height="4"/>',
  alR: '<path d="M20 3v18"/><rect x="5" y="6" width="12" height="4"/><rect x="10" y="14" width="7" height="4"/>',
  alT: '<path d="M3 4h18"/><rect x="6" y="7" width="4" height="12"/><rect x="14" y="7" width="4" height="7"/>',
  alM: '<path d="M3 12h18"/><rect x="6" y="5" width="4" height="14"/><rect x="14" y="8" width="4" height="8"/>',
  alB: '<path d="M3 20h18"/><rect x="6" y="5" width="4" height="12"/><rect x="14" y="10" width="4" height="7"/>',
  disH: '<path d="M4 4v16M20 4v16"/><rect x="10" y="7" width="4" height="10"/>',
  disV: '<path d="M4 4h16M4 20h16"/><rect x="7" y="10" width="10" height="4"/>',
  tl: '<path d="M4 6h16M4 12h10M4 18h13"/>',
  tc: '<path d="M4 6h16M7 12h10M5.500 18h13"/>',
  tr: '<path d="M4 6h16M10 12h10M7 18h13"/>',
  tj: '<path d="M4 6h16M4 12h16M4 18h16"/>',
};
export const ic = (name: string, size = 20): string =>
  X[name]
    ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${X[name]}</svg>`
    : appIcon(name, size);

/** 下から出る箱。閉じたら onClose */
export function sheet(host: HTMLElement, title: string, body: string, onClose?: () => void) {
  const ov = h(`<div class="mn-over"><div class="mn-sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="mn-sheet-h"><b>${esc(title)}</b><button class="mn-ib" data-close aria-label="閉じる">${ic('close')}</button></div>${body}</div></div>`);
  const close = () => {
    ov.remove();
    onClose?.();
  };
  ov.addEventListener('click', (e) => {
    if (e.target === ov || (e.target as Element).closest('[data-close]')) close();
  });
  host.append(ov);
  return { el: ov, remove: () => ov.remove(), close };
}
/** はい／いいえ。risky = 元に戻せないこと。やめる側を目立たせる */
export function ask(host: HTMLElement, o: { title: string; text: string; ok: string; cancel?: string; risky?: boolean }): Promise<boolean> {
  return new Promise((res) => {
    const s = sheet(host, o.title, `<p class="mn-p">${esc(o.text)}</p><div class="mn-2"><button class="mn-btn ${o.risky ? 'pri' : ''}" data-close>${esc(o.cancel ?? 'やめる')}</button><button class="mn-btn ${o.risky ? '' : 'pri'}" data-ok>${esc(o.ok)}</button></div>`, () => res(false));
    const b = s.el.querySelector<HTMLButtonElement>('[data-ok]')!;
    b.onclick = (e) => {
      e.stopPropagation();
      s.remove();
      res(true);
    };
    (o.risky ? s.el.querySelector<HTMLButtonElement>('.mn-btn[data-close]')! : b).focus();
  });
}
