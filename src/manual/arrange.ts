/**
 * 「並べて配置」: 好きな列 × 段で写真の枠を並べる。
 * - 新しく並べる … 空の枠を置いて、続けて写真を選ぶ
 * - 期間と向き … 列＝期間・行＝向きで、読み込んだ写真を自動で入れる（経過シート）
 * - 並べ直す … すでに置いてある写真を、同じ大きさの格子に置き直す
 */
import './arrange.css';
import { ANGLE_LABEL, ANGLES } from '../classify';
import type { Page, PhotoLayer } from '../doc/types';
import { bindSwitch, switchHtml } from '../ui/motion';
import { newLayer } from './deps';
import { esc, h, sheet } from './dom';
import { uid } from './ops';
import type { Box } from './ops';
import { copyThumb } from './panel';
import { photoLabel } from './start';
import type { ShotChoice } from './state';

/* ---------- 計算 ---------- */
/** 枠の縦 ÷ 横。null = ページいっぱいに広げる */
export type Ratio = number | null;
/** 同じ大きさの枠を、ページの真ん中に並べる。端数は内側に切り捨てるので、ページからはみ出さない */
export function gridBoxes(W: number, H: number, cols: number, rows: number, gap: number, ratio: Ratio): Box[] {
  const g = Math.round(gap);
  const mw = (W - g * (cols - 1)) / cols, mh = (H - g * (rows - 1)) / rows;
  const w = Math.max(1, Math.floor(ratio ? Math.min(mw, mh / ratio) : mw));
  const hh = Math.max(1, Math.floor(ratio ? Math.min(mh, w * ratio) : mh));
  const x0 = Math.floor((W - w * cols - g * (cols - 1)) / 2), y0 = Math.floor((H - hh * rows - g * (rows - 1)) / 2);
  return Array.from({ length: cols * rows }, (_, i) => ({ x: x0 + (i % cols) * (w + g), y: y0 + Math.floor(i / cols) * (hh + g), w, h: hh }));
}

export const isBeforeRound = (r?: string) => !!r && /^(術前|before$)/i.test(r);
/** 期間の見出し → 写真の上の表記（ほかの枠の BEFORE / AFTER とそろえる） */
export const roundText = (r: string) => (isBeforeRound(r) ? 'BEFORE' : r === '術直後' ? 'JUST AFTER' : r.replace(/^術後\s*/, 'AFTER ').trim());

/** 写真を入れ替えたときの、時期ラベルの文字。期間が変わったときだけ直し、自分で書いた文字はそのまま */
export function relabel(text: string, old: string | undefined, now: string | undefined): string {
  if (!now || old === now) return text;
  const before = isBeforeRound(now);
  if (/^(BEFORE|術前)$/.test(text)) return before ? text : text === '術前' ? '術後' : roundText(now);
  if (/^(AFTER|術後)$/.test(text)) return !before ? text : text === '術後' ? '術前' : 'BEFORE';
  return (old && text === roundText(old)) || /^(JUST AFTER|AFTER \d+(\.\d+)?\s?[DWMY])$/.test(text) ? roundText(now) : text;
}

/** 出てきた順（＝撮影した順）の期間 */
export const roundsOf = (shots: ShotChoice[]) => [...new Set(shots.flatMap((s) => (s.round ? [s.round] : [])))];
/** 向き。正面 → 斜め → 横 → あおり の順 */
export function anglesOf(shots: ShotChoice[]): string[] {
  const order = ANGLES.map((a) => ANGLE_LABEL[a]);
  const at = (a: string) => (order.includes(a) ? order.indexOf(a) : order.length);
  return [...new Set(shots.flatMap((s) => (s.angle ? [s.angle] : [])))].sort((a, b) => at(a) - at(b));
}

/** 見た目の順（上の段から、左から右）に並べる */
export function readingOrder<T extends Box>(ls: T[]): T[] {
  const cy = (b: Box) => b.y + b.h / 2;
  const rows: T[][] = [];
  for (const l of [...ls].sort((a, b) => cy(a) - cy(b))) {
    const row = rows[rows.length - 1];
    if (row && cy(l) - cy(row[0]) < Math.min(l.h, row[0].h) / 2) row.push(l);
    else rows.push([l]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.x + a.w / 2 - b.x - b.w / 2));
}

/** 枠を移す。角丸は大きさに合わせ、傾きは外す（傾いたままだと枠どうしが重なる） */
function toBox(l: PhotoLayer, b: Box): PhotoLayer {
  const k = Math.min(b.w, b.h) / Math.min(l.w, l.h);
  return { ...l, ...b, rot: 0, radius: l.radius * k };
}

/* ---------- 画面 ---------- */
export type Arranged =
  /** 新しい枠。pick = 続けて写真を選ぶ */
  | { kind: 'add'; layers: PhotoLayer[]; pick: boolean; missing: number }
  /** 置いてある写真を置き直す */
  | { kind: 'move'; layers: PhotoLayer[] };

type Mode = 'new' | 'auto' | 'move';
const PRESETS: [string, number, number][] = [['横に 3', 3, 1], ['横に 4', 4, 1], ['2 列 × 2 段', 2, 2], ['3 列 × 2 段', 3, 2], ['2 列 × 3 段', 2, 3], ['4 列 × 3 段', 4, 3]];
const GAPS: [string, number][] = [['なし', 0], ['細い', 0.01], ['ふつう', 0.02], ['広い', 0.04]];
const RATIOS: [string, Ratio][] = [['縦長', 1.25], ['正方形', 1], ['全面', null]];
/** 前に選んだ形（画面を開いている間だけ覚える） */
const last = { cols: 3, rows: 1, gap: 1, ratio: 0, label: true };

export function openArrange(host: HTMLElement, o: { page: Page; selected: ReadonlySet<string>; shots: ShotChoice[]; done(r: Arranged): void }) {
  const { page, shots } = o;
  const free = page.layers.filter((l): l is PhotoLayer => l.kind === 'photo' && !l.locked && !l.hidden);
  const picked = free.filter((l) => o.selected.has(l.id));
  const chosen = picked.length > 1;
  const targets = readingOrder(chosen ? picked : free);
  const rounds = roundsOf(shots), angles = anglesOf(shots);
  const canAuto = rounds.length > 0 && angles.length > 0;
  const find = (r: string, a: string) => shots.find((s) => s.round === r && s.angle === a);

  let mode: Mode = chosen ? 'move' : 'new';
  let moveCols = Math.min(4, Math.max(1, Math.round(Math.sqrt(targets.length * 1.2))));
  // 期間は術前と、あとの方から 3 つまで。向きは、選んだ期間にそろっているものから 3 つまで
  const onR = new Set(rounds.length > 4 ? [rounds[0], ...rounds.slice(-3)] : rounds);
  const whole = angles.filter((a) => [...onR].every((r) => find(r, a)));
  const onA = new Set((whole.length ? whole : angles).slice(0, 3));

  const seg = (name: string, items: string[], on: number) => `<div class="mn-seg" role="group" aria-label="${name}">${items.map((t, i) => `<button data-s="${name}" data-n="${i}" class="${i === on ? 'on' : ''}" aria-pressed="${i === on}">${t}</button>`).join('')}</div>`;
  const chips = (k: 'r' | 'a', all: string[], on: Set<string>) => `<div class="mn-chips">${all.map((t, i) => `<button class="mn-chip ${on.has(t) ? 'on' : ''}" data-${k}="${i}" aria-pressed="${on.has(t)}">${esc(t)}</button>`).join('')}</div>`;

  const s = sheet(host, '並べて配置', '<div class="mn-seg mn-arr-t" role="group" aria-label="並べ方"></div><div class="mn-arr"><div class="mn-arr-v"></div><div class="mn-arr-c"></div></div><button class="mn-btn pri mn-arr-go"></button>');
  const $ = (q: string) => s.el.querySelector<HTMLElement>(q)!;
  const go = $('.mn-arr-go') as HTMLButtonElement;

  /** いまの選び方での、列・段・マスの中身（undefined = 空の枠） */
  const plan = () => {
    const R = rounds.filter((r) => onR.has(r)), A = angles.filter((a) => onA.has(a));
    const cols = mode === 'new' ? last.cols : mode === 'auto' ? R.length : moveCols;
    const rows = mode === 'new' ? last.rows : mode === 'auto' ? A.length : Math.ceil(targets.length / moveCols);
    const cells = mode === 'auto' ? A.flatMap((a) => R.map((r) => find(r, a))) : mode === 'move' ? targets.map((l) => shots.find((x) => x.id === l.shotId)) : [];
    const boxes = cols && rows ? gridBoxes(page.w, page.h, cols, rows, GAPS[last.gap][1] * Math.min(page.w, page.h), RATIOS[last.ratio][1]) : [];
    return { R, A, cols, rows, cells, boxes: mode === 'move' ? boxes.slice(0, targets.length) : boxes };
  };

  const draw = () => {
    const p = plan();
    const n = p.boxes.length;
    const off = mode === 'move' && targets.length < 2;
    const tabs: [Mode, string][] = [['new', '新しく並べる'], ...(canAuto ? [['auto', '期間と向きで'] as [Mode, string]] : []), ['move', '並べ直す']];
    $('.mn-arr-t').innerHTML = tabs.map(([k, t]) => `<button data-m="${k}" class="${k === mode ? 'on' : ''}" aria-pressed="${k === mode}">${t}</button>`).join('');

    // 見取り図
    const k = Math.min(200 / page.w, 200 / page.h);
    const pg = h(`<div class="mn-arr-pg" style="width:${page.w * k}px;height:${page.h * k}px"></div>`);
    p.boxes.forEach((b, i) => {
      const c = p.cells[i];
      const cell = h(`<i class="${mode === 'auto' && !c ? 'none' : ''}" style="left:${b.x * k}px;top:${b.y * k}px;width:${b.w * k}px;height:${b.h * k}px">${c || mode === 'auto' ? '' : i + 1}</i>`);
      if (c) cell.append(copyThumb(c.thumb));
      pg.append(cell);
    });
    const have = p.cells.filter(Boolean).length;
    const say = off ? '' : !n ? '期間と向きを 1 つ以上選んでください' : mode === 'auto' ? `${p.cols} 列 × ${p.rows} 段。写真 ${have} 枚${n - have ? `、空の枠 ${n - have} 個` : ''}` : `${p.cols} 列 × ${p.rows} 段・${n} ${mode === 'new' ? '個' : '枚'}`;
    $('.mn-arr-v').replaceChildren(pg, h(`<small>${say}</small>`));

    const both = `<div class="mn-arr-2"><div><b>すき間</b>${seg('すき間', GAPS.map((g) => g[0]), last.gap)}</div><div><b>枠の形</b>${seg('枠の形', RATIOS.map((r) => r[0]), last.ratio)}</div></div>`;
    const four = ['1', '2', '3', '4'];
    $('.mn-arr-c').innerHTML =
      mode === 'new'
        ? `<div><b>よく使う形</b><div class="mn-chips">${PRESETS.map(([t, c, r], i) => `<button class="mn-chip ${c === last.cols && r === last.rows ? 'on' : ''}" data-p="${i}" aria-pressed="${c === last.cols && r === last.rows}">${t}</button>`).join('')}</div></div>
          <div class="mn-arr-2"><div><b>列（横に並ぶ数）</b>${seg('列', four, last.cols - 1)}</div><div><b>段（縦に並ぶ数）</b>${seg('段', four, last.rows - 1)}</div></div>${both}`
        : mode === 'auto'
          ? `<div><b>期間（左から）</b>${chips('r', rounds, onR)}</div><div><b>向き（上から）</b>${chips('a', angles, onA)}</div>${both}
            <label class="mn-tgl"><span>期間の文字を写真に入れる</span>${switchHtml('mn-arr-lb', last.label, '期間の文字を写真に入れる')}</label>
            <p class="mn-note">同じ期間・同じ向きの写真が何枚もあるときは、最初の 1 枚を入れます。あとから入れ替えられます。</p>`
          : off
            ? '<p class="mn-p">並べ直すには、写真の枠が 2 つ以上いります。ロックや非表示のものは数えません。</p>'
            : `<div><b>列（横に並ぶ数）</b>${seg('列', Array.from({ length: Math.min(6, targets.length) }, (_, i) => String(i + 1)), moveCols - 1)}</div>${both}
              <p class="mn-note">${chosen ? `選んでいる写真 ${targets.length} 枚` : `このページの写真 ${targets.length} 枚すべて`}を、いまの並び順（左上から）で置き直します。${chosen ? '' : '一部だけのときは、先に上のバーの「複数を選ぶ」で選んでから開いてください。'}</p>`;
    const sw = s.el.querySelector<HTMLElement>('.m-switch');
    if (sw) bindSwitch(sw, (on) => (last.label = on));
    go.textContent = mode === 'new' ? (n === 1 ? '枠を置いて写真を選ぶ' : `枠を ${n} 個置いて写真を選ぶ`) : mode === 'auto' ? (have ? `写真 ${have} 枚を並べる` : '空の枠を並べる') : '並べ直す';
    go.disabled = off || !n;
  };

  s.el.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button');
    if (!b || b === go) return;
    const d = b.dataset;
    const flip = (set: Set<string>, v: string) => void (set.has(v) ? set.delete(v) : set.add(v));
    if (d.m) mode = d.m as Mode;
    else if (d.p) [, last.cols, last.rows] = PRESETS[Number(d.p)];
    else if (d.r) flip(onR, rounds[Number(d.r)]);
    else if (d.a) flip(onA, angles[Number(d.a)]);
    else if (d.s) {
      const n = Number(d.n);
      if (d.s === 'すき間') last.gap = n;
      else if (d.s === '枠の形') last.ratio = n;
      else if (d.s === '段') last.rows = n + 1;
      else if (mode === 'move') moveCols = n + 1;
      else last.cols = n + 1;
    } else return;
    const key = Object.entries(d).map(([k, v]) => `[data-${k}="${v}"]`).join('');
    draw();
    s.el.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
  });

  go.onclick = () => {
    const p = plan();
    s.remove();
    if (mode === 'move') return o.done({ kind: 'move', layers: targets.map((l, i) => toBox(l, p.boxes[i])) });
    if (mode === 'new') return o.done({ kind: 'add', pick: true, missing: 0, layers: p.boxes.map((b) => newLayer('photo', { ...b, role: 'single', label: null })) });
    // 同じ向きの行を 1 組にする。術前の列を基準に、顔の位置・大きさと明るさがそろう
    const pairs = p.A.map(() => (p.cols > 1 ? uid() : undefined));
    const layers = p.boxes.map((b, i) => {
      const r = p.R[i % p.cols], row = Math.floor(i / p.cols);
      return newLayer('photo', {
        ...b, role: isBeforeRound(r) ? 'before' : 'after', pairId: pairs[row], shotId: p.cells[i]?.id ?? null,
        angleHint: ANGLES.find((a) => ANGLE_LABEL[a] === p.A[row]), label: last.label ? photoLabel(roundText(r)) : null,
      });
    });
    o.done({ kind: 'add', pick: false, missing: layers.filter((l) => !l.shotId).length, layers });
  };
  draw();
}
