/**
 * カスタムに初めから入っているテンプレート（白・黒・金）。
 * 文字は「ここに入れる」と分かる見本だけにする（効果をうたう文を初めから入れない）。
 * 写真は、選んである患者のものを期間と向きで自動で入れる。なければ空の枠になる
 */
import { ANGLE_LABEL } from '../classify';
import type { Angle } from '../classify';
import { noteLayers, tight } from '../doc/note';
import type { Layer, Page, PhotoLayer, TextLayer } from '../doc/types';
import { FONTS } from '../finish';
import { isBeforeRound, roundsOf, roundText } from './arrange';
import { newLayer, newPage } from './deps';
import { uid } from './ops';
import type { LogoLayerEx } from './panel';
import { photoLabel } from './start';
import type { ShotChoice } from './state';

/** 患者の術式から分かること（術式マスタ） */
export interface Facts { names: string[]; all: string; prices: string[]; risk: string }
interface From { shots: ShotChoice[]; facts?: Facts }
export interface Preset { id: string; name: string; note: string; make(f: From): Page }

const MIN = FONTS[0].css, GO = FONTS[1].css;
const BLACK = '#111111', INK = '#1b1b1b', WHITE = '#ffffff', GOLD = '#d9ab5e';

/* ---------- 部品 ---------- */
const text = (s: string, x: number, y: number, w: number, size: number, o: Partial<TextLayer> = {}): TextLayer =>
  tight(newLayer('text', { text: s, x, y, w, size, align: 'left', color: INK, weight: 700, lineHeight: 1.3, font: GO, ...o }));
/** 高さに収まるまで文字を小さくする */
const fit = (l: TextLayer, h: number, min = 18): TextLayer => {
  let t = l;
  while (t.h > h && t.size > min) t = tight({ ...t, size: t.size - 1 });
  return t;
};
const box = (x: number, y: number, w: number, h: number, fill: string) => newLayer('shape', { shape: 'rect', x, y, w, h, fill });
const logo = (x: number, y: number, w: number, color: string): Layer => ({ ...newLayer('logo', { logoId: 'yoko', x, y, w, h: w * 0.173 }), color }) as LogoLayerEx;
const page = (bg: string, layers: Layer[], h = 1350): Page => ({ ...newPage(1080, h), bg, layers });

/* ---------- 写真 ---------- */
const SIDE: Angle[] = ['profileL', 'profileR', 'obliqueL', 'obliqueR', 'front'];
const FRONT: Angle[] = ['front', 'obliqueL', 'obliqueR'];
/** 目元の施術は、横顔より正面を先に使う */
const side = (f: From): Angle[] => (f.facts?.names.some((n) => /二重|目|眼|瞼|涙袋/.test(n)) ? FRONT : SIDE);
const find = (f: From, r: string | undefined, a: Angle) => f.shots.find((s) => !!r && s.round === r && s.angle === ANGLE_LABEL[a]);
/** 術前と、いちばん新しい術後 */
const ends = (f: From) => {
  const R = roundsOf(f.shots);
  return { b: R.find(isBeforeRound), a: R.filter((r) => !isBeforeRound(r)).pop() };
};
/** どの期間にもそろっている向きを選ぶ。なければ、いちばん多くそろう向き */
const angleOf = (f: From, rounds: (string | undefined)[], want: Angle[]): Angle => {
  const n = (a: Angle) => rounds.filter((r) => find(f, r, a)).length;
  return want.reduce((m, a) => (n(a) > n(m) ? a : m), want[0]);
};
interface Pair { x: number; y: number; w: number; h: number; gap?: number; want?: Angle[]; label?: boolean; size?: number; empty?: boolean }
/** 術前・術後を左右に置く */
const pair = (f: From, o: Pair): PhotoLayer[] => {
  const gap = o.gap ?? 6, w = (o.w - gap) / 2;
  const { b, a } = o.empty ? { b: undefined, a: undefined } : ends(f);
  const angle = angleOf(f, [b, a], o.want ?? side(f));
  const pairId = uid();
  return (['before', 'after'] as const).map((role, i) => {
    const r = role === 'before' ? b : a;
    const label = { ...photoLabel(role === 'before' ? 'BEFORE' : r ? roundText(r) : 'AFTER')!, size: o.size ?? 3.4 };
    return newLayer('photo', { x: o.x + i * (w + gap), y: o.y, w, h: o.h, role, pairId, shotId: find(f, r, angle)?.id ?? null, ...(!o.empty && { angleHint: angle }), label: o.label === false ? null : label });
  });
};
const PROC = '施術名を入力', RISK = 'リスク・副作用を入力';
const procs = (f: From) => f.facts?.names.slice(0, 3).join('・') || PROC;
const auto = (blank: string, key: 'procs' | 'other' = 'other') => ({ auto: { key, blank } });
/** 自分で作った形を開くとき、施術名の欄に今の患者の施術名を入れる */
export const fillPage = (p: Page, f: From): Page => ({ ...p, layers: p.layers.map((l) => (l.kind === 'text' && l.auto?.key === 'procs' ? fit(tight({ ...l, text: procs(f) }), Math.max(l.h, l.size * 1.4)) : l)) });
const MONEY = '000,000円（税込）', PRICE = '施術名　000,000円';

/* ---------- 8 種類 ---------- */
const cover: Preset = {
  id: 'cover', name: '表紙', note: '施術名・見出し・前後の写真',
  make: (f) => page(BLACK, [
    ...pair(f, { x: 0, y: 410, w: 1080, h: 940 }),
    fit(text(procs(f), 72, 70, 936, 42, { color: GOLD, letterSpacing: 3, ...auto(PROC, 'procs') }), 60),
    text('ここに見出しを\n入れます', 72, 142, 936, 96, { color: WHITE, font: MIN, lineHeight: 1.24 }),
  ]),
};
const compare: Preset = {
  id: 'compare', name: '比較', note: '前後の写真を大きく',
  make: (f) => page(WHITE, [
    ...pair(f, { x: 0, y: 0, w: 1080, h: 1164, want: FRONT }),
    fit(text(procs(f), 56, 1220, 600, 54, { font: MIN, ...auto(PROC, 'procs') }), 76),
    logo(700, 1230, 324, BLACK),
  ]),
};
const explain: Preset = {
  id: 'explain', name: '説明つき', note: '写真に説明と線を添える',
  make: (f) => {
    const P = pair(f, { x: 0, y: 144, w: 1080, h: 1040 });
    const n = (s: string, x: number) => noteLayers({ w: 1080, h: 1350 }, s, x, 230, 1.35, GOLD);
    return page(WHITE, [logo(350, 42, 380, BLACK), ...P, ...n('術前の説明を入力', 36), ...n('術後の説明を入力', 582),
      fit(text(procs(f), 60, 1238, 960, 40, { align: 'center', ...auto(PROC, 'procs') }), 60)]);
  },
};
const course: Preset = {
  id: 'course', name: '経過', note: '期間ごとに並べる',
  make: (f) => {
    const R = roundsOf(f.shots);
    const b = R.find(isBeforeRound);
    const cols: (string | undefined)[] = R.length > 1 ? [...(b ? [b] : []), ...R.filter((r) => r !== b).slice(b ? -2 : -3)] : b ? [b, undefined, undefined] : [undefined, ...R, ...(R.length ? [] : [undefined, undefined])];
    const w = (1080 - 6 * (cols.length - 1)) / cols.length;
    const first = angleOf(f, cols, FRONT);
    const rows = [first, angleOf(f, cols, side(f).filter((x) => x !== first))];
    const photos = rows.flatMap((angle, j) => {
      const pairId = uid();
      return cols.map((r, i) => {
        const word = r ? roundText(r) : i ? 'AFTER' : 'BEFORE';
        return newLayer('photo', { x: i * (w + 6), y: 176 + j * 536, w, h: 530, role: r ? (isBeforeRound(r) ? 'before' : 'after') : i ? 'after' : 'before', pairId, angleHint: angle,
          shotId: find(f, r, angle)?.id ?? null, label: j ? null : { ...photoLabel(word)!, pos: 'tc', size: 3 } });
      });
    });
    return page(BLACK, [...photos, text('術後の経過', 60, 44, 480, 68, { color: WHITE, font: MIN }), fit(text(procs(f), 560, 66, 460, 36, { color: GOLD, align: 'right', ...auto(PROC, 'procs') }), 56), logo(400, 1274, 280, WHITE)]);
  },
};
const cost: Preset = {
  id: 'cost', name: '費用とリスク', note: '施術内容・費用・リスクの一覧',
  make: (f) => {
    const rows: [string, string, string][] = [
      ['施術内容', f.facts?.all || PROC, PROC],
      ['費用（税込）', f.facts?.prices.join('\n') || PRICE, PRICE],
      ['リスク', f.facts?.risk || RISK, RISK],
    ];
    const lay = (size: number): { L: Layer[]; end: number } => {
      let y = 176;
      const L = rows.flatMap(([k, v, blank]): Layer[] => {
        const t = text(v, 332, y, 688, size, { weight: 500, lineHeight: 1.6, ...auto(blank) });
        const head = text(k, 60, y, 262, size, { lineHeight: 1.6 });
        const line = box(60, y + t.h + 20, 960, 2, '#d9d9d9');
        y += t.h + 44;
        return [head, t, line];
      });
      return { L, end: y };
    };
    const shrink = (limit: number, min: number) => {
      let size = 36, r = lay(size);
      while (r.end > limit && size > min) r = lay((size -= 2));
      return r;
    };
    // 長いときは文字を小さくする。読みにくい大きさになるなら、写真をやめて 1 ページを文字に使う
    const near = shrink(690, 22);
    const photos = near.end <= 690;
    const { L } = photos ? near : shrink(1236, 14);
    return page(WHITE, [box(0, 0, 1080, 128, BLACK), text('施術内容・費用・リスク', 60, 32, 960, 50, { color: WHITE, font: MIN }), ...L, ...(photos ? pair(f, { x: 60, y: 694, w: 960, h: 524, size: 3 }) : []), logo(400, 1262, 280, BLACK)]);
  },
};
const cases: Preset = {
  id: 'cases', name: '複数症例', note: '4 つの症例を並べる（写真は選んで入れる）',
  make: (f) => page('#efe9df', [
    text('お悩み別の症例', 60, 48, 960, 72, { align: 'center', font: MIN }),
    ...[0, 1, 2, 3].flatMap((i): Layer[] => {
      const x = 44 + (i % 2) * 510, y = 184 + Math.floor(i / 2) * 576;
      return [box(x, y, 482, 548, WHITE), ...pair(f, { x, y, w: 482, h: 464, label: false, empty: true }), text('お悩みを入力', x, y + 480, 482, 36, { align: 'center' })];
    }),
  ]),
};
const campaign: Preset = {
  id: 'campaign', name: 'キャンペーン', note: '期間・価格・小さな前後写真',
  make: (f) => page('#f1e5cf', [
    logo(350, 56, 380, INK),
    text('施術名\nキャンペーン', 60, 160, 960, 106, { align: 'center', font: MIN, lineHeight: 1.22 }),
    box(240, 452, 600, 80, BLACK),
    text('0月0日 〜 0月0日', 240, 466, 600, 40, { align: 'center', color: WHITE }),
    ...pair(f, { x: 160, y: 578, w: 760, h: 500, gap: 20, size: 2.8 }),
    text(MONEY, 60, 1116, 960, 76, { align: 'center', font: MIN }),
    fit(text(`リスク：${f.facts?.risk || RISK}`, 90, 1236, 900, 26, { align: 'center', weight: 500, ...auto(`リスク：${RISK}`) }), 80, 16),
  ]),
};
const story: Preset = {
  id: 'story', name: 'ストーリーズ・リール表紙', note: '縦長 9:16。上下のボタンで隠れる所は空ける',
  make: (f) => page(BLACK, [
    ...pair(f, { x: 0, y: 660, w: 1080, h: 860, size: 3.8 }),
    fit(text(procs(f), 90, 272, 900, 44, { align: 'center', color: GOLD, letterSpacing: 3, ...auto(PROC, 'procs') }), 64),
    text('ここに見出しを\n入れます', 60, 360, 960, 100, { align: 'center', color: WHITE, font: MIN, lineHeight: 1.26 }),
    logo(350, 1592, 380, WHITE),
  ], 1920),
};

/** 選ぶ画面の並び。set = まとめて 1 つの作品にする */
export const GROUPS: { title: string; items: Preset[]; set?: boolean }[] = [
  { title: '症例投稿', items: [cover, explain, cost], set: true },
  { title: '写真を見せる', items: [compare, course, cases] },
  { title: 'お知らせ・縦長', items: [campaign, story] },
];
