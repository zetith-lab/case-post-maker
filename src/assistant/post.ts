/**
 * 守屋先生モード：投稿のひな形（1080×1350）に、写真・術式・価格・リスクを入れた作品を作る。
 * 1 = 表紙、2 = 解説（写真の上に説明と線）、3 = 費用とリスク、そのあとに使い回しのページ（予約案内など。この端末に置く画像）。
 * できた作品はカスタムで開いて直す。
 */
import { boardPenalty, type Angle, type Shot } from '../classify';
import { docFromType, type ShotSet } from '../doc/autofill';
import { builtinType } from '../doc/catalog';
import { newDoc, newLayer, newPage } from '../doc/model';
import { noteLayers, tight } from '../doc/note';
import type { Doc, Layer, Page, PhotoLayer, TextLayer } from '../doc/types';
import type { Patient } from '../dropbox';
import { FONTS } from '../finish';
import { idb, POST_PAGES_KEY, pruneImages } from '../manual/image-store';
import * as MS from '../master';
import { afterRounds, befores, host, S } from './state';

const W = 1080, H = 1350;
const NAVY = '#263c70', WHITE = '#ffffff';
const SERIF = FONTS[0].css, SANS = FONTS[1].css;

/** まだ書き換えていない文字。書き出す前に知らせる */
export const TODO = { label: '施術名を入力', catch: '見出しを入力', lead: '施術のポイントを入力', pre: '術前の気になる点', post1: '変化したところ', post2: '工夫したところ', proc: '術式を入力', price: '価格を入力', risk: 'リスクを入力' };

/* ---------- 使い回しのページ（この端末だけ。患者の写真は入れない） ---------- */
export interface FixedPage { src: string; w: number; h: number }
export function fixedPages(): FixedPage[] {
  try {
    const a = JSON.parse(localStorage.getItem(POST_PAGES_KEY) ?? '[]');
    return Array.isArray(a) ? a.filter((x) => typeof x?.src === 'string' && x.w > 0 && x.h > 0) : [];
  } catch {
    return [];
  }
}
export const MAX_FIXED = 7;
export async function addFixed(files: File[]): Promise<void> {
  const list = fixedPages();
  for (const f of files.slice(0, MAX_FIXED - list.length)) {
    const c = await host.loadPhoto(f, 2160);
    const src = `mimg:post-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    await idb('readwrite', (s) => s.put(c.toDataURL('image/jpeg', 0.95), src));
    list.push({ src, w: c.width, h: c.height });
    localStorage.setItem(POST_PAGES_KEY, JSON.stringify(list));
  }
}
export function dropFixed(src: string): void {
  localStorage.setItem(POST_PAGES_KEY, JSON.stringify(fixedPages().filter((x) => x.src !== src)));
  void pruneImages();
}
export const fixedUrl = (src: string) => idb<string | undefined>('readonly', (s) => s.get(src));

/* ---------- 文字 ---------- */
/** 表紙の 2 行目・3 行目の、はじめの大きさと、収める高さ */
export const SIZE = { lead: { size: 48, h: 62 }, sub: { size: 35, h: 48 } };
const text = (p: Page, init: Partial<TextLayer>) => tight(newLayer('text', p, { align: 'left', color: WHITE, weight: 500, lineHeight: 1.35, font: SANS, ...init }));
/** 高さに収まるまで文字を小さくする */
export function fitIn(l: TextLayer, h: number): TextLayer {
  let t = l;
  while (t.h > h && t.size > 16) t = tight({ ...t, size: t.size - 1 });
  return t;
}
interface Info { names: string; short: string[]; prices: string[]; risk: string }
export function info(p: Patient | null): Info {
  const ms = p ? MS.matchProcedures(p.procedures) : [];
  const rows = MS.matchedRows(ms);
  const names = [...new Set(ms.map((m) => m.row?.name ?? m.token))];
  const prices = names.map((n) => {
    const r = rows.find((x) => x.name === n);
    return `□ ${n}　${r?.price || (r?.monitor ? `モニター価格 ${r.monitor}` : TODO.price)}`;
  });
  const risk = [...new Set(rows.flatMap((r) => r.risk.split(/[、,，・\n]/)).map((x) => x.trim().replace(/。$/, '').replace(/(など|等)$/, '')).filter(Boolean))];
  // 表紙には、内輪の略称（表にない言葉・SN や KN・抜去や修正）は出さない。全部の術式は 2・3 ページ目に載る
  const open = (n: string) => !/抜去|修正|^[A-Za-z]{2}/.test(n);
  const known = rows.filter((r) => open(r.name)).map((r) => r.subtitle || r.name);
  const short = [...new Set(known.length ? known : names.filter(open))];
  return { names: names.join('、') || TODO.proc, short, prices: prices.length ? prices : [`□ ${TODO.proc}　${TODO.price}`], risk: risk.length ? `${risk.join('、')}など` : TODO.risk };
}

/** 表紙のいちばん上の文字。鼻の施術はまとめて「鼻整形」、ほかは術式名のまま ＋ でつなぐ */
const coverLabel = (short: string[]) => (short.length ? [...new Set(short.map((n) => (/鼻|貴族|猫/.test(n) ? '鼻整形' : n)))].join('＋') : TODO.label);

/** 表紙の見出し・3 行目の目印（レイヤーの名前） */
export const BIG = '表紙の見出し', SUB = '表紙の術式';
const pen = document.createElement('canvas').getContext('2d')!;
const wide = (s: string, size: number, font: string, weight: number) => ((pen.font = `${weight} ${size}px ${font}`), pen.measureText(s).width);
/**
 * 表紙の見出し：施術名の右に、「」で囲んだ言葉を大きく（1 文字目は傾けてさらに大きく）、残りを小さめに並べる。
 * 例）「ちゅん」を作る。 入りきらないときは、全体を同じ割合で小さくする
 */
export function bigTitle(p: Page, s: string, x0: number): TextLayer[] {
  const m = s.match(/^([^「」]*)「([^「」]+)」([^「」]*)$/);
  const [pre, word, post] = m ? [m[1], m[2], m[3]] : s.length <= 6 ? ['', s, ''] : [s, '', ''];
  const parts = [
    { t: pre, size: 60, mid: 97, rot: 0 },
    { t: [...word][0] ?? '', size: 141, mid: 79, rot: -17 },
    { t: [...word].slice(1).join(''), size: 83, mid: 89, rot: 0 },
    { t: post, size: 60, mid: 97, rot: 0 },
  ].filter((x) => x.t);
  const w = parts.map((x) => wide(x.t, x.size, SERIF, 500));
  const k = Math.min(1, (W - 20 - x0) / w.reduce((a, b) => a + b, 0));
  let x = x0;
  return parts.map((a, i) => {
    // 箱は少し広めにして、端末ごとの字幅の違いで折り返さないようにする
    const box = w[i] * k + 12;
    const l = text(p, { name: BIG, text: a.t, font: SERIF, x: x - 6, w: box, size: Math.round(a.size * k), align: 'center', rot: a.rot, lineHeight: 1.2 });
    x += w[i] * k;
    return { ...l, y: a.mid - l.h / 2 };
  });
}

/* ---------- ページ ---------- */
/** その向きのペア。候補の中で、写真がいちばんそろっている向きを使う（同じなら、記録ボード入りや横倒しの少ないほう） */
function pair(shots: ShotSet, angles: Angle[], afterLabel: string, y: number, h: number): PhotoLayer[] {
  const t = builtinType('face-pair')!;
  const made = angles.map((a) => docFromType({ ...t, builtin: false, angles: [a] }, shots, { afterLabel, labelWord: 'en' }).pages[0].layers.filter((l): l is PhotoLayer => l.kind === 'photo'));
  const full = (l: PhotoLayer[]) => l.filter((x) => x.shotId).length;
  const of = new Map<string, Shot>([...shots.before, ...shots.after].map((s) => [s.id, s]));
  const bad = (l: PhotoLayer[]) => l.reduce((n, x) => n + (of.has(x.shotId ?? '') ? boardPenalty(of.get(x.shotId!)!) : 0), 0);
  const best = made.reduce((a, b) => (full(b) > full(a) || (full(b) === full(a) && bad(b) < bad(a)) ? b : a));
  return best.map((l) => ({ ...l, x: l.role === 'before' ? 0 : W / 2, y, w: W / 2, h }));
}

export function postDoc(p: Patient | null, shots: ShotSet, afterLabel: string): Doc {
  const { names, short, prices, risk } = info(p);
  const page = (f: (p: Page) => Layer[]): Page => {
    const q = newPage(W, H, NAVY);
    return { ...q, layers: f(q) };
  };
  const cover = page((q) => {
    const name = coverLabel(short);
    let size = 76;
    while (size > 30 && wide(name, size, SANS, 700) > 440) size--;
    const label = text(q, { text: name, x: 18, w: Math.ceil(wide(name, size, SANS, 700)) + 8, size, weight: 700, lineHeight: 1.2 });
    label.y = 63 - label.h / 2;
    return [
    ...pair(shots, ['front'], afterLabel, 292, 1058).map((l) => ({ ...l, label: l.label && { ...l.label, text: l.label.text.replace(/^BEFORE$/, 'Before').replace(/^JUST AFTER$/, 'JustAfter').replace(/^AFTER/, 'After') } })),
    label,
    ...bigTitle(q, `「${TODO.catch.slice(0, 3)}」${TODO.catch.slice(3)}`, label.x + label.w + 24),
    newLayer('shape', q, { shape: 'rect', fill: WHITE, x: 0, y: 130, w: 250, h: 4 }),
    fitIn(text(q, { text: TODO.lead, font: SERIF, x: 15, y: 154, w: 1050, size: SIZE.lead.size, align: 'center', lineHeight: 1.25 }), SIZE.lead.h),
    fitIn(text(q, { name: SUB, text: `${p?.doctor ? `${p.doctor}による` : ''}${short.join('＋') || TODO.proc}`, x: 15, y: 228, w: 1050, size: SIZE.sub.size, align: 'center', weight: 700, lineHeight: 1.25 }), SIZE.sub.h),
    ];
  });
  const point = page((q) => [
    ...pair(shots, ['obliqueL', 'obliqueR'], afterLabel, 120, 1080),
    newLayer('logo', q, { logoId: 'yoko', color: WHITE, x: 290, y: 24, w: 500, h: 72 }),
    ...noteLayers(q, TODO.pre, 40, 180),
    ...noteLayers(q, TODO.post1, 760, 180),
    ...noteLayers(q, TODO.post2, 760, 1060, 1, WHITE, true),
    fitIn(text(q, { text: `${names}\nリスク　${risk}`, x: 30, y: 1210, w: 1020, size: 34, lineHeight: 1.3, lineSizes: { 1: 0.8 } }), 130),
  ]);
  const lines = ['・施術内容、価格（税込）', ...prices, '・施術に伴う有害事象（リスク）', risk];
  const cost = page((q) => [
    ...pair(shots, ['profileL', 'profileR'], afterLabel, 310, 1040),
    fitIn(text(q, { text: lines.join('\n'), x: 30, y: 16, w: 1020, size: 34, lineHeight: 1.35, lineSizes: { 0: 0.88, [lines.length - 2]: 0.88, [lines.length - 1]: 0.88 } }), 282),
  ]);
  const fixed = fixedPages().map((f): Page => {
    const q = newPage(W, H, WHITE);
    const k = Math.min(W / f.w, H / f.h), w = Math.round(f.w * k), h = Math.round(f.h * k);
    return { ...q, layers: [newLayer('image', q, { name: '使い回しのページ', src: f.src, x: (W - w) / 2, y: (H - h) / 2, w, h, locked: true })] };
  });
  return newDoc('manual', '症例投稿', { pages: [cover, point, cost, ...fixed], patientPath: p?.path, typeId: POST_TYPE });
}
export const POST_TYPE = 'post';

/** いま読み込んである写真から作る（術後が 2 回分以上あれば、新しいほう） */
export function postNow(): Doc {
  const a = afterRounds().pop();
  return postDoc(S.patient, { before: befores(), after: a?.r.shots ?? [] }, a?.r.label ?? 'AFTER');
}

/** 書き出す前に知らせること：書き換えていない文字、空の写真枠、価格・リスクの抜け */
export function postGaps(d: Doc): string[] {
  if (d.from.typeId !== POST_TYPE) return [];
  const out: string[] = [];
  d.pages.forEach((p, i) => {
    if (p.layers.map((l) => (l.kind === 'text' && l.name === BIG && !l.hidden ? l.text : '')).join('') === TODO.catch) out.push(`${i + 1} ページ：「${TODO.catch}」のままです`);
    for (const l of p.layers) {
      if (l.hidden) continue;
      if (l.kind === 'photo' && !l.shotId) out.push(`${i + 1} ページ：写真の枠が空いています`);
      if (l.kind === 'text') for (const t of Object.values(TODO)) if (l.text.includes(t)) out.push(`${i + 1} ページ：「${t}」のままです`);
    }
  });
  const all = d.pages.flatMap((p) => p.layers).map((l) => (l.kind === 'text' && !l.hidden ? l.text : '')).join('\n').normalize('NFKC');
  if (!/\d[\d,]*\s*円|¥\s*\d|\d\s*万/.test(all) && !all.includes(TODO.price)) out.push('価格が入っていません');
  if (!/リスク|副作用|有害事象/.test(all)) out.push('リスクが入っていません');
  return [...new Set(out)];
}
