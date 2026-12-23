/** 「写真を選ぶ」の一覧。期間（撮影回）ごとに折りたたみ、向きで絞れる */
import './arrange.css';
import type { PhotoLayer } from '../doc/types';
import { ripple } from '../ui/motion';
import { anglesOf, isBeforeRound, roundsOf } from './arrange';
import { esc, h, ic } from './dom';
import { copyThumb } from './panel';
import type { ShotChoice } from './state';

/** 直前に開いていた期間（術前・術後の枠ごと）と、向きの絞り込み。続けて選ぶときに引き継ぐ */
export interface PickMemo { open: Map<PhotoLayer['role'], string>; angle: string | null }
export const newMemo = (): PickMemo => ({ open: new Map(), angle: null });

const OTHER = 'そのほか';

/** 最初に開く期間：いま入っている写真の回 → 直前に開いていた回 → 役割に合う回（術前／最後の回） */
export function firstRound(shots: ShotChoice[], l: Pick<PhotoLayer, 'role' | 'shotId'>, memo: PickMemo): string {
  const all = roundsOf(shots);
  const now = shots.find((s) => s.id === l.shotId);
  if (now) return now.round ?? OTHER;
  const was = memo.open.get(l.role);
  if (was && all.includes(was)) return was;
  const after = all.filter((r) => !isBeforeRound(r));
  return (l.role === 'after' ? after[after.length - 1] : l.role === 'before' ? all.find(isBeforeRound) : undefined) ?? all[0];
}

/** 一覧を box に入れる。期間が分からない写真だけのときは、折りたたまずに並べる */
export function fillPicker(box: HTMLElement, o: { shots: ShotChoice[]; layer: Pick<PhotoLayer, 'role' | 'shotId'>; memo: PickMemo; pick(q: ShotChoice, b: HTMLElement): void }) {
  const { shots, layer, memo } = o;
  const grid = (list: ShotChoice[], name: (q: ShotChoice) => string) => {
    const g = h('<div class="mn-grid"></div>');
    for (const q of list) {
      const b = h(`<button class="mn-pick ${q.id === layer.shotId ? 'on' : ''}" aria-label="${esc(q.label)}"><span></span><small>${esc(name(q))}</small></button>`);
      b.firstElementChild!.append(copyThumb(q.thumb));
      ripple(b);
      b.onclick = () => o.pick(q, b);
      g.append(b);
    }
    return g;
  };
  const rounds = roundsOf(shots);
  if (!rounds.length) return box.append(grid(shots, (q) => q.label));
  if (shots.some((s) => !s.round)) rounds.push(OTHER);

  const angles = anglesOf(shots);
  if (memo.angle && !angles.includes(memo.angle)) memo.angle = null;
  const first = firstRound(shots, layer, memo);
  const open = new Set([first]);
  memo.open.set(layer.role, first);
  const now = shots.find((s) => s.id === layer.shotId);

  const chips = h('<div class="mn-chips mn-angs" role="group" aria-label="向きで絞る"></div>');
  const list = h('<div class="mn-rds"></div>');
  const draw = () => {
    chips.replaceChildren(...[null, ...angles].map((a) => {
      const b = h(`<button class="mn-chip ${memo.angle === a ? 'on' : ''}" aria-pressed="${memo.angle === a}">${esc(a ?? 'すべての向き')}</button>`);
      b.onclick = () => {
        memo.angle = a;
        draw();
        (chips.querySelector('.on') as HTMLElement | null)?.focus({ preventScroll: true });
      };
      return b;
    }));
    list.replaceChildren(...rounds.map((r) => {
      const mine = shots.filter((s) => (s.round ?? OTHER) === r && (!memo.angle || s.angle === memo.angle));
      const sec = h(`<section class="mn-rd"><button class="mn-rd-h"><b>${esc(r)}</b><small>${mine.length} 枚</small>${now && (now.round ?? OTHER) === r ? '<em>いまの写真</em>' : ''}${ic('chev', 16)}</button><div class="mn-rd-b"></div></section>`);
      const head = sec.firstElementChild as HTMLElement, body = sec.lastElementChild as HTMLElement;
      // 縮小版は開いたときに作る（全部の期間をいちどに描かない）
      const show = () => {
        const on = open.has(r);
        head.setAttribute('aria-expanded', String(on));
        body.hidden = !on;
        if (on && !body.childElementCount) body.append(mine.length ? grid(mine, (q) => q.angle ?? q.label) : h(`<p class="mn-note">${esc(memo.angle ?? '')}の写真はありません。</p>`));
      };
      head.onclick = () => {
        if (open.delete(r)) return show();
        open.add(r);
        memo.open.set(layer.role, r);
        show();
      };
      show();
      return sec;
    }));
  };
  draw();
  if (angles.length > 1) box.append(chips);
  box.append(list);
  // 期間が多いとき、開いた期間が画面の下に隠れないように
  if (rounds.indexOf(first) > 2) list.children[rounds.indexOf(first)].scrollIntoView({ block: 'start' });
}
