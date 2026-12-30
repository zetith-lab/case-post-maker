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
import { senzai } from './senzai';
import { afterRounds, befores, host, S } from './state';

const W = 1080, H = 1350;
const NAVY = '#263c70', WHITE = '#ffffff';
const SERIF = FONTS[0].css, SANS = FONTS[1].css;

/** まだ書き換えていない文字。書き出す前に知らせる */
export const TODO = { label: '施術名を入力', catch: '見出しを入力', pre: '術前の気になる点', post1: '変化したところ', post2: '工夫したところ', proc: '術式を入力', price: '価格を入力', risk: 'リスクを入力' };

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

/** カスタムのテンプレートに入れる施術名・費用・リスク。表にないものは空にして、見本の文字のままにする */
export function facts(p: Patient): { names: string[]; all: string; prices: string[]; risk: string } {
  const i = info(p);
  const known = MS.matchProcedures(p.procedures).length > 0;
  return { names: i.short, all: i.names === TODO.proc ? '' : i.names, prices: known ? i.prices.map((x) => x.replace(/^□ /, '')) : [], risk: i.risk === TODO.risk ? '' : i.risk };
}

/*
 * 表紙の決まり（公開済みの表紙 71 枚を数えて決めた）
 * ・紺の帯は高さ 318。左上に「鼻整形」と短い線、その右に明朝の見出し 1〜2 行、下に太字で術式の行
 * ・見出しが 1 行のときは、下に細い説明行を足すことがある
 * ・目立たせるのは見出しの中の 1 語だけ。太いゴシックで少し大きく
 * ・写真は 2 ページ目の解説と同じ向き。文字は BEFORE / AFTER 3M の大文字
 */
const BAND = 318;
const NOSE = /鼻|貴族|猫/;
/** 左上の文字。鼻の施術はまとめて「鼻整形」、小鼻だけなら術式名のまま。ほかの部位は ＋ でつなぐ */
const coverLabel = (short: string[]) => {
  if (!short.length) return TODO.label;
  if (short.every((n) => /^(小鼻|鼻翼)/.test(n))) return short.join('＋');
  return [...new Set(short.map((n) => (NOSE.test(n) ? '鼻整形' : n)))].join('＋');
};
/** 術式の行。鼻フルがあれば代表してそれだけ（〇〇鼻フル症例）。なければ鼻の施術を 2 つまで */
const coverSub = (short: string[]) => {
  const nose = short.filter((n) => NOSE.test(n));
  const full = nose.find((n) => n.includes('鼻フル'));
  if (full) return /鼻フル$/.test(full) && !full.includes('使用した') ? `${full}症例` : full;
  return (nose.length ? nose : short).slice(0, 2).join('＋') || TODO.proc;
};

/** 表紙の文字の目印（レイヤーの名前） */
export const LABEL = '表紙のラベル', BIG = '表紙の見出し', LEAD = '表紙の説明行', SUB = '表紙の術式';
const pen = document.createElement('canvas').getContext('2d')!;
const wide = (s: string, size: number, font: string, weight: number) => ((pen.font = `${weight} ${size}px ${font}`), pen.measureText(s).width);
/** 中心の高さ cy に置く */
const at = (l: TextLayer, cy: number): TextLayer => ({ ...l, y: cy - l.h / 2 });

/**
 * 表紙の見出しと説明行。見出しの「／」は改行、「」で囲んだ 1 語は目立たせる。
 * 左上の文字が短ければその右に、長ければ（鼻整形＋脂肪吸引など）線の下に置く
 */
export function coverText(p: Page, title: string, lead = ''): { big: TextLayer[]; lead: TextLayer | null } {
  const lb = p.layers.find((l) => l.kind === 'text' && l.name === LABEL);
  const right = lb ? lb.x + lb.w : 0;
  const long = right > 340;
  const lines = title.split(/\s*[／\n]\s*/).filter(Boolean).slice(0, 3);
  const n = lines.length, rows = n + (lead ? 1 : 0);
  // 行ごとの中心の高さと、見出しの大きさの上限
  const [ys, max] = long
    ? rows === 1 ? [[198], 72] : rows === 2 ? [[168, 228], 50] : [[156, 196, 236], 34]
    : rows === 1 ? [[186], 78] : rows === 2 ? [lead ? [84, 190] : [78, 182], 76] : [[52, 132, 212], 60];
  const x0 = long || rows === 1 ? 60 : Math.max(right + 14, 250), x1 = W - 16;
  const cx = (x0 + x1) / 2;
  const runs = lines.map((t) => {
    const m = t.match(/^([^「」]*)「([^「」]+)」([^「」]*)$/);
    return m ? [{ t: m[1], hot: false }, { t: m[2], hot: true }, { t: m[3], hot: false }].filter((x) => x.t) : [{ t, hot: false }];
  });
  const w = (x: { t: string; hot: boolean }, size: number) => (x.hot ? wide(x.t, size * 1.1, SANS, 700) : wide(x.t, size, SERIF, 500));
  const sum = (a: (typeof runs)[number], size: number) => a.reduce((v, x) => v + w(x, size), 0);
  let size = max;
  while (size > 24 && runs.some((a) => sum(a, size) > x1 - x0)) size--;
  const big = runs.flatMap((a, i) => {
    let x = cx - sum(a, size) / 2;
    return a.map((q) => {
      // 箱は少し広めにして、端末ごとの字幅の違いで折り返さないようにする
      const l = text(p, { name: BIG, text: q.t, font: q.hot ? SANS : SERIF, weight: q.hot ? 700 : 500, x: x - 6, w: w(q, size) + 12, size: Math.round(q.hot ? size * 1.1 : size), align: 'center', lineHeight: 1.2 });
      x += w(q, size);
      return at(l, ys[i]);
    });
  });
  if (!lead) return { big, lead: null };
  let ls = Math.min(46, size);
  // 説明行は線より下なので、左へ広く使える
  const lx = 60;
  while (ls > 20 && wide(lead, ls, SERIF, 500) > x1 - lx) ls--;
  const lw = wide(lead, ls, SERIF, 500) + 12;
  return { big, lead: at(text(p, { name: LEAD, text: lead, font: SERIF, x: Math.max(lx - 6, Math.min(cx - lw / 2, x1 + 6 - lw)), w: lw, size: ls, align: 'center', lineHeight: 1.2 }), ys[n]) };
}

/** 2 ページ目の下の帯：術式は明朝でまん中、リスクは小さく右寄せ（公開済みの投稿と同じ） */
function footer(p: Page, names: string, risk: string): TextLayer[] {
  const r = fitIn(text(p, { text: `リスク　${risk}`, x: 30, w: 1020, size: 24, align: 'right', lineHeight: 1.3 }), 46);
  r.y = H - 10 - r.h;
  const top = 1206, room = r.y - 4 - top;
  // 術式の名前の途中で折り返さないように、「、」で行を分ける
  const rows = (size: number) => names.split('、').reduce<string[]>((a, n, i, all) => {
    const t = i < all.length - 1 ? `${n}、` : n, last = a[a.length - 1];
    if (last && wide(last + t, size, SERIF, 500) <= 1000) a[a.length - 1] = last + t;
    else a.push(t);
    return a;
  }, []);
  const make = (size: number) => text(p, { text: rows(size).join('\n'), font: SERIF, x: 30, w: 1020, size, align: 'center', lineHeight: 1.3 });
  let n = make(38);
  while (n.h > room && n.size > 16) n = make(n.size - 1);
  return [at(n, top + room / 2), r];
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

/** 上下のペア（寝た姿勢の写真用） */
const stack = (l: PhotoLayer[], y: number, h: number): PhotoLayer[] => {
  const e = (h - 8) / 2;
  return l.map((x) => ({ ...x, x: 0, w: W, y: x.role === 'before' ? y : y + e + 8, h: e }));
};
type Make = (f: (p: Page) => Layer[]) => Page;
const page: Make = (f) => {
  const q = newPage(W, H, NAVY);
  return { ...q, layers: f(q) };
};
const logo = (q: Page) => newLayer('logo', q, { logoId: 'yoko', color: WHITE, x: 290, y: 24, w: 500, h: 72 });
/** 「追加」で選べるページ。どれも、読み込んである写真を入れた状態で作る */
export function postPages(): { label: string; note: string; make(): Page }[] {
  const a = afterRounds().pop(), shots = { before: befores(), after: a?.r.shots ?? [] }, label = a?.r.label ?? 'AFTER';
  const { names, risk } = info(S.patient);
  const notes = (q: Page) => [...noteLayers(q, TODO.pre, 40, 180), ...noteLayers(q, TODO.post1, 760, 180)];
  const point = (angles: Angle[]) => () => page((q) => [...pair(shots, angles, label, 120, 1080), logo(q), ...notes(q), ...footer(q, names, risk)]);
  const plain = (angles: Angle[]) => () => page((q) => [...pair(shots, angles, label, 120, 1080), logo(q), ...footer(q, names, risk)]);
  return [
    { label: '解説・斜め', note: '前後に説明と線を付ける', make: point(['obliqueR', 'obliqueL']) },
    { label: '解説・横顔', note: '前後に説明と線を付ける', make: point(['profileL', 'profileR']) },
    { label: 'あおり', note: '下から見た前後', make: plain(['aori']) },
    { label: 'あおり（上下）', note: '寝た姿勢の写真を上下に並べる', make: () => page((q) => [...stack(pair(shots, ['aori'], label, 120, 1080), 120, 1080), logo(q), ...footer(q, names, risk)]) },
    { label: '正面', note: '前後だけを並べる', make: plain(['front']) },
    { label: '費用とリスク', note: '横顔の前後と、価格・リスク', make: () => costPage(S.patient, shots, label) },
  ];
}
function costPage(p: Patient | null, shots: ShotSet, afterLabel: string): Page {
  const { prices, risk } = info(p);
  const lines = ['・施術内容、価格（税込）', ...prices, '・施術に伴う有害事象（リスク）', risk];
  // 宣材：費用の帯の右上に、足もとを帯の下にそろえて置く。文字はその左に収める
  const s = senzai();
  const sk = s ? Math.min(294 / s.h, 300 / s.w) : 0;
  const sw = s ? Math.round(s.w * sk) : 0, sh = s ? Math.round(s.h * sk) : 0;
  return page((q) => [
    ...pair(shots, ['profileL', 'profileR'], afterLabel, 310, 1040),
    fitIn(text(q, { text: lines.join('\n'), x: 30, y: 16, w: s ? 1012 - sw : 1020, size: 34, lineHeight: 1.35, lineSizes: { 0: 0.88, [lines.length - 2]: 0.88, [lines.length - 1]: 0.88 } }), 282),
    ...(s ? [newLayer('image', q, { name: '宣材', src: s.src, x: W - 18 - sw, y: 310 - sh, w: sw, h: sh })] : []),
  ]);
}

export function postDoc(p: Patient | null, shots: ShotSet, afterLabel: string): Doc {
  const { names, short, risk } = info(p);
  // 解説と同じ向きの写真を使う
  const main: Angle[] = ['obliqueL', 'obliqueR'];
  const cover = page((q) => {
    const name = coverLabel(short);
    let size = 76;
    while (size > 30 && wide(name, size, SANS, 700) > W - 40) size--;
    const label = at(text(q, { name: LABEL, text: name, x: 18, w: Math.ceil(wide(name, size, SANS, 700)) + 8, size, weight: 700, lineHeight: 1.2 }), 65);
    const base = [...pair(shots, main, afterLabel, BAND, H - BAND), label, newLayer('shape', q, { shape: 'rect', fill: WHITE, x: 0, y: 130, w: Math.max(250, label.x + label.w + 8), h: 4 })];
    const sub = fitIn(text(q, { name: SUB, text: `${p?.doctor ? `${p.doctor}による` : ''}${coverSub(short)}`, x: 250, w: W - 266, size: 34, align: 'center', weight: 700, lineHeight: 1.25 }), 46);
    return [...base, ...coverText({ ...q, layers: base }, TODO.catch).big, at(sub, 282)];
  });
  const point = page((q) => [
    ...pair(shots, main, afterLabel, 120, 1080),
    logo(q),
    ...noteLayers(q, TODO.pre, 40, 180),
    ...noteLayers(q, TODO.post1, 760, 180),
    ...noteLayers(q, TODO.post2, 760, 1060, 1, WHITE, true),
    ...footer(q, names, risk),
  ]);
  const cost = costPage(p, shots, afterLabel);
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
