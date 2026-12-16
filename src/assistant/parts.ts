/** ② の画面で共通に使う部品：絵の置き場所・上の帯・型の絵・言葉 */
import { ANGLE_LABEL, type Shot } from '../classify';
import { renderPage } from '../doc/render';
import type { CaseType, Doc, Page } from '../doc/types';
import { feedbackBtn } from '../feedback';
import { icon } from '../icons';
import { ring } from '../ui/motion';
import { ctx, host, loading, make, photosOf, S, unitsOf } from './state';

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const num = (s: string | number) => `<span class="num">${s}</span>`;

/* ---------- HTML の中に canvas を置く ---------- */
let queue: HTMLCanvasElement[] = [];
export const put = (c: HTMLCanvasElement) => `<i data-cv="${queue.push(c) - 1}"></i>`;
const place = (root: HTMLElement) => {
  root.querySelectorAll<HTMLElement>('[data-cv]').forEach((i) => i.replaceWith(queue[Number(i.dataset.cv)]));
  queue = [];
};
/** 画面を描く。同じ画面の描き直しでは、スクロールの位置を保つ */
export function view(name: string, html: () => string): HTMLElement {
  const side = host.app.querySelector('.side')?.scrollTop ?? 0;
  const same = host.screen() === name;
  const restore = host.setScreen(name);
  const root = document.createElement('div');
  root.className = 'as';
  root.innerHTML = html();
  place(root);
  host.app.replaceChildren(root);
  restore();
  const s = root.querySelector('.side');
  if (same && s) s.scrollTop = side;
  return root;
}
/** 画面の上に重ねる（大きく見る・全部から選ぶ） */
export function overlay(title: string, html: string, right = ''): { el: HTMLElement; close(): void } {
  const el = document.createElement('div');
  el.className = 'as as-ov';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', title);
  el.innerHTML = `<header class="bar"><div class="bar-l"><button class="ic" data-x aria-label="閉じる">${icon('close')}</button></div><b>${esc(title)}</b><div class="bar-r">${right}</div></header>${html}`;
  place(el);
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  const close = () => {
    el.remove();
    document.removeEventListener('keydown', key, true);
  };
  document.addEventListener('keydown', key, true);
  el.querySelector<HTMLElement>('[data-x]')!.onclick = close;
  document.body.append(el);
  el.querySelector<HTMLElement>('[data-x]')!.focus();
  return { el, close };
}
export const on = (root: ParentNode, q: string, f: (b: HTMLButtonElement) => void) =>
  root.querySelectorAll<HTMLButtonElement>(q).forEach((b) => b.addEventListener('click', () => f(b)));

/* ---------- 絵 ---------- */
export const pic = (d: Doc, p: Page, h: number) => put(renderPage(p, ctx, { scale: Math.min(1, (h * 2) / p.h), pages: d.pages }));
/** 写真そのもの（枠いっぱいに切り抜く） */
export function thumbOf(s: Shot, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  [c.width, c.height] = [w, h];
  const k = Math.max(w / s.photo.width, h / s.photo.height);
  const [sw, sh] = [s.photo.width * k, s.photo.height * k];
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(s.photo, (w - sw) / 2, (h - sh) * 0.4, sw, sh);
  return c;
}

/* ---------- 上の帯 ---------- */
const STEPS = [['patient', '撮影回'], ['types', '型'], ['photos', '写真'], ['export', '書き出し']] as const;
export type Step = (typeof STEPS)[number][0];
/** 済んだ所は押して戻れる。戻っても選んだ写真・調整は残る */
export function bar(now: Step, back: string, right = ''): string {
  const at = STEPS.findIndex(([k]) => k === now);
  const p = S.patient;
  return `<header class="bar"><div class="bar-l"><button class="ic" data-go="${back}" aria-label="戻る">${icon('back')}</button>
    <span class="who">${p ? `<b>${esc(p.kana || '—')}</b> <small class="num">${esc(p.karte)}</small>` : '<b>端末の写真</b>'}</span></div>
    <nav class="steps" aria-label="手順">${STEPS.map(([k, l], i) => `${i ? icon('chev', 14) : ''}${i < at ? `<button data-go="${k}">${l}</button>` : `<span class="${i === at ? 'now' : ''}" ${i === at ? 'aria-current="step"' : ''}>${l}</span>`}`).join('')}</nav>
    <div class="bar-r">${right}${feedbackBtn().replace('class="ib"', 'class="ic"')}</div></header>`;
}
export const plainBar = (title: string, back: string, o: { x?: boolean; right?: string } = {}) =>
  `<header class="bar"><div class="bar-l"><button class="ic" data-go="${back}" aria-label="${o.x ? 'やめる' : '戻る'}">${icon(o.x ? 'close' : 'back')}</button></div><b>${esc(title)}</b><div class="bar-r">${o.right ?? ''}</div></header>`;

/* ---------- 読み込みの進み具合 ---------- */
export const loadLine = () => {
  const l = S.load;
  if (!l) return '';
  if (loading()) return `<div class="busyline" data-load><span data-ring></span><span>写真を読み込み中　<b class="num" data-count>${l.done} / ${l.all}</b> 枚</span><button class="ln" data-stop>取り消す</button></div>`;
  const n = l.failed.length;
  return n ? `<div class="busyline"><span class="warn">${n} 枚を読み込めませんでした${l.error ? `<small style="display:block">${esc(l.error)}</small>` : ''}</span><button class="ln" data-retry>${icon('refresh', 18)}もう一度</button></div>` : '';
};
let ringSet: ((v: number) => void) | null = null;
export function bindLoad(root: HTMLElement) {
  const at = root.querySelector('[data-ring]');
  if (!at || !S.load) return (ringSet = null);
  const r = ring(S.load.done / S.load.all);
  at.replaceWith(r.el);
  ringSet = r.set;
}
/** 1 枚読むごとに、数字と輪だけを変える */
export function stepLoad() {
  if (!S.load) return;
  const c = host.app.querySelector('[data-count]');
  if (c) c.textContent = `${S.load.done} / ${S.load.all}`;
  ringSet?.(S.load.done / Math.max(1, S.load.all));
}

/* ---------- 型の絵：Canva の投稿のどこに入るか ＋ 出る写真 ---------- */
type Rect = [x: number, y: number, w: number, h: number];
interface Place { use: string; where: string; post: [number, number]; slots: Rect[] }
const FEED: [number, number] = [1080, 1350];
const STORY: [number, number] = [1080, 1920];
/** 大きさは測った値（docs/spec/アシスタントモード.md）。置き場所は目安 */
const PLACE: Record<string, Place> = {
  campaign: { use: 'キャンペーン投稿の、縦長の小さな窓 2 つ', where: 'フィード', post: FEED, slots: [[90, 560, 424, 565], [566, 560, 424, 565]] },
  'catalog-pair': { use: '鼻整形カタログの 1 枚目', where: 'フィード', post: FEED, slots: [[27, 540, 1027, 766]] },
  'catalog-rows': { use: '鼻整形カタログの 2 枚目。斜めと横の 2 段', where: 'フィード', post: FEED, slots: [[50, 330, 980, 450], [50, 820, 980, 450]] },
  'face-pair': { use: '横幅いっぱいの比較。向きごとに 1 ページ', where: 'フィード', post: FEED, slots: [[0, 169, 1080, 1012]] },
  'story-lr': { use: '真四角に近い写真を、左右に並べる', where: 'ストーリー', post: STORY, slots: [[0, 700, 540, 520], [540, 700, 540, 520]] },
  'story-tb': { use: '目元のアップを、上下に並べる', where: 'ストーリー', post: STORY, slots: [[0, 420, 1080, 534], [0, 990, 1080, 534]] },
  'part-pair': { use: '部位のアップを、横長の 1 枚で', where: 'フィード', post: FEED, slots: [[0, 405, 1080, 540]] },
  'part-split': { use: '部位のアップを、上下 2 段に 1 枚ずつ', where: 'フィード', post: FEED, slots: [[0, 130, 1080, 534], [0, 690, 1080, 534]] },
  'concern-card': { use: '鼻のお悩み別 4 マスの、1 マス分', where: 'フィード', post: FEED, slots: [[86, 330, 427, 375], [567, 330, 427, 375], [86, 830, 427, 375], [567, 830, 427, 375]] },
  'reel-pair': { use: 'リールの動画に重ねる小窓', where: 'リール', post: STORY, slots: [[263, 1240, 554, 388]] },
};
/** 使う所（自分で作った型） */
export const USES = ['フィード', 'ストーリー', 'リール'] as const;
/** 自分で作った型：写真欄の大きさから、真ん中に置く。k は Canva での大きさ ÷ 書き出す大きさ */
export function placeFor(where: string, w: number, h: number, split: boolean): Place {
  const post = where === 'ストーリー' || where === 'リール' ? STORY : FEED;
  const k = Math.min(1, post[0] / w, post[1] / h);
  const [sw, sh] = [w * k, h * k];
  const y = (post[1] - sh) / 2;
  const slots: Rect[] = !split
    ? [[(post[0] - sw) / 2, y, sw, sh]]
    : sw * 2 + 24 <= post[0]
      ? [[post[0] / 2 - sw - 12, y, sw, sh], [post[0] / 2 + 12, y, sw, sh]]
      : sh * 2 + 24 <= post[1]
        ? [[(post[0] - sw) / 2, post[1] / 2 - sh - 12, sw, sh], [(post[0] - sw) / 2, post[1] / 2 + 12, sw, sh]]
        : [[post[0] * 0.02, post[1] * 0.5 - (post[0] * 0.47 * h) / w / 2, post[0] * 0.47, (post[0] * 0.47 * h) / w], [post[0] * 0.51, post[1] * 0.5 - (post[0] * 0.47 * h) / w / 2, post[0] * 0.47, (post[0] * 0.47 * h) / w]];
  return { use: split ? '前後を 1 枚ずつ置く' : '前後を並べた 1 枚を置く', where, post, slots };
}
export const placeOf = (t: CaseType): Place => PLACE[t.id] ?? placeFor(t.use && (USES as readonly string[]).includes(t.use) ? t.use : 'フィード', t.w, t.h, t.arrangement === 'split');
/** 型の絵のラベルは、小さくても位置が読めるように大きめに描く */
const makeBig = (t: CaseType) => make(t.label ? { ...t, label: { ...t.label, size: t.label.style === 'corner' ? 10 : 11 } } : t);
/** 左に Canva の投稿（写真が入る所）、右に出る写真（1 枚ずつ枠で囲む）。どの型も高さ h にそろえる。読み込み中は骨組み */
export function typePic(t: CaseType, h: number, room: number, pl: Place = placeOf(t), caption = false): string {
  const k = h / pl.post[1];
  const px = (n: number) => `${(n * k).toFixed(1)}px`;
  const bones = `<span class="tp"><span class="m-skel" style="width:${px(pl.post[0])};height:${h}px"></span><span class="m-skel" style="width:${room}px;height:${h}px"></span></span>`;
  if (loading()) return bones;
  const d = makeBig(t);
  const split = t.arrangement === 'split';
  const mini = `<span class="post" style="width:${px(pl.post[0])};height:${h}px">${pl.slots
    .map(([x, y, w, hh], i) => `<span class="slot" style="left:${px(x)};top:${px(y)};width:${px(w)};height:${px(hh)}">${d.pages[i] && (split || t.angles.length > 1 || !i) && i < (t.id === 'concern-card' ? 1 : 9) ? pic(d, d.pages[i], hh * k) : ''}</span>`)
    .join('')}</span>`;
  // 出る写真：同じ組を重ねずに並べる。横長は上下、縦長は左右
  const show = d.pages.slice(0, split || t.id === 'catalog-rows' ? 2 : 1);
  const tall = t.w / t.h > 1.2 && show.length > 1;
  const n = show.length;
  const s = tall ? Math.min(room / t.w, (h - 8) / n / t.h) : Math.min((room - 8 * (n - 1)) / n / t.w, h / t.h);
  const files = `<span class="outs ${tall ? 'col' : ''}" style="width:${room}px;height:${h}px">${show
    .map((p) => `<span class="out ${d.pages.length > 2 && !split ? 'many' : ''}" style="width:${(t.w * s).toFixed(1)}px;height:${(t.h * s).toFixed(1)}px">${pic(d, p, t.h * s)}</span>`)
    .join('')}</span>`;
  return `<span class="tp">${caption ? `<span><small>Canva の${pl.where}</small>${mini}</span><span><small>出る写真 ${d.pages.length} 枚</small>${files}</span>` : mini + files}</span>`;
}

/* ---------- 言葉 ---------- */
const LABEL_POS: Record<string, string> = { bl: '左下', tl: '左上', br: '右下', tr: '右上', bc: '下の帯', tc: '上の帯' };
export const labelWord = (t: CaseType) =>
  !t.label ? 'ラベルなし' : t.label.style === 'band' ? `ラベルは${t.label.pos === 'tc' ? '上' : '下'}の帯` : `ラベル${LABEL_POS[t.label.pos] ?? ''}${t.label.style === 'box' ? '・箱入り' : ''}`;
export const ratio = (t: Pick<CaseType, 'w' | 'h'>) => {
  const r = t.w / t.h;
  const near = ([[1, 1], [4, 5], [3, 4], [4, 3], [2, 1], [2, 3], [8, 7], [9, 16]] as const).find(([a, b]) => Math.abs(a / b - r) < 0.012);
  return near ? near.join(':') : `${r.toFixed(2)}:1`;
};
export const shape = (t: CaseType) => {
  const r = t.w / t.h;
  return `${r > 1.6 ? '横長' : r > 1.12 ? 'やや横長' : r > 0.9 ? 'ほぼ正方形' : '縦長'} ${ratio(t)}`;
};
export const how = (t: CaseType) => (t.arrangement === 'split' ? '前後を別々の写真で' : '前後を並べて 1 枚で');
export const spec = (t: CaseType) => `${t.arrangement === 'split' ? '前後を別々に' : '前後を 1 枚に'}・${ratio(t)}・${num(`${t.w}×${t.h}`)}`;
/** 組の名前（2 段に別の向きが入る型は「斜め・横」） */
export const unitName = (u: Page[]) => [...new Set(u.flatMap(photosOf).map((l) => ANGLE_LABEL[l.angleHint ?? 'front']))].join('・') || '写真';
/** 足りない写真の知らせ（型の絵の下） */
export const lackText = (d: Doc) =>
  unitsOf(d)
    .flatMap((u) => u.flatMap(photosOf))
    .filter((l) => !l.shotId)
    .map((l) => `${ANGLE_LABEL[l.angleHint ?? 'front']}の${l.role === 'before' ? '術前' : '術後'}がありません`);
export const roundWord = (label: string) => (label === 'BEFORE' ? '術前' : label === 'JUST AFTER' ? '術直後' : `術後 ${label.replace(/^AFTER\s*/, '')}`.trim());
