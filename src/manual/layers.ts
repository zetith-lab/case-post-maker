/** レイヤーの一覧（上にあるものほど前）。ドラッグで並べ替え・見せる/隠す・ロック・複数選ぶ */
import type { Layer } from '../doc/types';
import { esc, h, ic } from './dom';
import { mapLayers, moveTo } from './ops';
import { layerName } from './panel';
import type { Ed } from './state';

const KIND_ICON = { photo: 'photos', text: 'text', shape: 'shapes', image: 'wand', logo: 'logo', pen: 'pen' } as const;

export function makeLayers(ed: Ed, box: HTMLElement) {
  const row = (l: Layer) => {
    const name = layerName(l);
    return `<div class="mn-lr ${ed.sel.has(l.id) ? 'on' : ''} ${l.hidden ? 'off' : ''} ${l.groupId ? 'g' : ''}" data-id="${l.id}">
      <i class="mn-grip" data-grip aria-label="ドラッグで並べ替え" title="ドラッグで並べ替え">${ic('grip', 16)}</i>
      <button class="mn-ln" data-pick>${ic(l.kind === 'image' ? 'photos' : l.kind === 'pen' && l.arch ? 'curve' : KIND_ICON[l.kind], 16)}<span>${esc(name)}</span>${l.groupId ? `<small>まとまり</small>` : ''}</button>
      <button class="mn-ib xs" data-eye aria-label="${l.hidden ? '見せる' : '隠す'}：${esc(name)}" title="${l.hidden ? '見せる' : '隠す'}">${ic(l.hidden ? 'eyeOff' : 'eye', 17)}</button>
      <button class="mn-ib xs ${l.locked ? '' : 'dim'}" data-lock aria-label="${l.locked ? 'ロックを外す' : 'ロックする'}：${esc(name)}" title="${l.locked ? 'ロックを外す' : 'ロックする'}">${ic(l.locked ? 'lock' : 'unlock', 16)}</button></div>`;
  };
  let drag: { id: string; ghost: HTMLElement; line: HTMLElement; to: number; dy: number } | null = null;
  const build = () => {
    if (drag) return;
    const top = box.scrollTop;
    const L = [...ed.page.layers].reverse();
    box.innerHTML =
      (L.length ? L.map(row).join('') : '<p class="mn-note">まだ何も置いていません。左の「追加」から置けます。</p>') +
      `<button class="mn-lr bg ${ed.sel.size ? '' : 'on'}" data-bg><i class="mn-sw" style="${ed.page.bg ? `background:${esc(ed.page.bg)}` : ''}"></i><span>背景・ページの大きさ</span></button>`;
    box.scrollTop = top;
  };
  box.addEventListener('click', (e) => {
    const t = e.target as Element;
    if (t.closest('[data-bg]')) return ed.select([]);
    const r = t.closest<HTMLElement>('.mn-lr');
    const l = ed.layer(r?.dataset.id ?? null);
    if (!l) return;
    if (t.closest('[data-eye]')) return ed.edit((p) => mapLayers(p, new Set([l.id]), (q) => ({ ...q, hidden: !q.hidden })));
    if (t.closest('[data-lock]')) return ed.edit((p) => mapLayers(p, new Set([l.id]), (q) => ({ ...q, locked: !q.locked })));
    if (t.closest('[data-pick]')) {
      const m = e as MouseEvent;
      if (m.shiftKey || m.metaKey || ed.multi) ed.toggle([l.id]);
      // まとまりは、もう一度押すと中の 1 つだけを選ぶ
      else ed.select(ed.sel.has(l.id) && ed.sel.size > 1 ? [l.id] : ed.withGroup(l.id));
    }
  });
  box.addEventListener('pointerdown', (e) => {
    const g = (e.target as Element).closest('[data-grip]');
    const r = g?.closest<HTMLElement>('.mn-lr');
    if (!r) return;
    e.preventDefault();
    const b = r.getBoundingClientRect();
    const ghost = h(`<div class="mn-lr mn-ghost">${r.querySelector('.mn-ln')!.innerHTML}</div>`);
    Object.assign(ghost.style, { width: `${b.width}px`, left: `${b.left}px`, top: `${b.top}px` });
    const line = h('<div class="mn-drop"></div>');
    box.closest('.mn')!.append(ghost);
    r.classList.add('drag');
    drag = { id: r.dataset.id!, ghost, line, to: -1, dy: e.clientY - b.top };
    box.setPointerCapture(e.pointerId);
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.ghost.style.top = `${e.clientY - drag.dy}px`;
    const bb = box.getBoundingClientRect();
    if (e.clientY < bb.top + 24) box.scrollTop -= 8;
    else if (e.clientY > bb.bottom - 24) box.scrollTop += 8;
    const rows = [...box.querySelectorAll<HTMLElement>('.mn-lr[data-id]')].filter((r) => r.dataset.id !== drag!.id);
    let i = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return e.clientY < b.top + b.height / 2;
    });
    if (i < 0) i = rows.length;
    drag.to = rows.length - i; // 一覧は前から順、配列は下から順
    (rows[i] ?? box.querySelector('[data-bg]')!).before(drag.line);
  });
  const end = (e: PointerEvent) => {
    const d = drag;
    if (!d) return;
    drag = null;
    d.ghost.remove();
    d.line.remove();
    if (e.type === 'pointerup' && d.to >= 0) ed.edit((p) => moveTo(p, d.id, d.to));
    build();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  ed.on((c) => c !== 'live' && c !== 'view' && build());
  build();
}
