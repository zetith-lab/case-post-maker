/**
 * 初めから入っている型と、院ごとの並びの初期値。
 * 大きさ・組み方・ラベルは docs/spec/アシスタントモード.md の「型の一覧」のとおり（Canva の写真欄と同じ縦横比）。
 */
import type { Angle } from '../classify';
import type { Part } from '../render';
import type { Arrangement, CaseType, CaseTypeSlot } from './types';

/** 写真の組み方（「＋ 型を作る」の選択肢と同じ） */
export type SlotLayout =
  /** 左右ペアを 1 枚 */
  | 'pair'
  /** 上下 2 枚を 1 枚 */
  | 'stack'
  /** 術前・術後を別々のファイル */
  | 'split';
export const SLOT_LAYOUT_LABEL: Record<SlotLayout, string> = {
  pair: '左右ペアを 1 枚',
  stack: '上下 2 枚を 1 枚',
  split: '術前・術後を別々のファイル',
};

/** 組み方と大きさから写真欄を作る。split の w・h は 1 枚の大きさ */
export function slotsFor(layout: SlotLayout, w: number, h: number): { arrangement: Arrangement; slots: CaseTypeSlot[] } {
  const slot = (role: 'before' | 'after', x: number, y: number, sw: number, sh: number): CaseTypeSlot => ({ x, y, w: sw, h: sh, role, pairId: 'p1' });
  if (layout === 'split') return { arrangement: 'split', slots: [slot('before', 0, 0, w, h), slot('after', 0, 0, w, h)] };
  if (layout === 'stack') {
    const a = Math.round(h / 2);
    return { arrangement: 'one', slots: [slot('before', 0, 0, w, a), slot('after', 0, a, w, h - a)] };
  }
  const a = Math.round(w / 2);
  return { arrangement: 'one', slots: [slot('before', 0, 0, a, h), slot('after', a, 0, w - a, h)] };
}

const WHITE = '#ffffff';
const LABEL_BG = 'rgba(20,24,28,.72)';
/** ① と同じ、左下の文字だけ */
const CORNER_BL: CaseType['label'] = { style: 'corner', pos: 'bl', size: 3.7, color: WHITE };
/** 右上・小さめ */
const CORNER_TR: CaseType['label'] = { style: 'corner', pos: 'tr', size: 3.6, color: WHITE };
/** 箱入り・小さめ */
const BOX: CaseType['label'] = { style: 'box', pos: 'bl', size: 4.6, color: WHITE, bandColor: LABEL_BG };
/** 下の帯 */
const BAND: CaseType['label'] = { style: 'band', pos: 'bc', size: 4.6, color: WHITE, bandColor: LABEL_BG };

const builtin = (id: string, name: string, layout: SlotLayout, w: number, h: number, o: Partial<CaseType> & Pick<CaseType, 'angles' | 'clinics'>): CaseType => ({
  id,
  name,
  builtin: true,
  w,
  h,
  ...slotsFor(layout, w, h),
  label: null,
  blurEyes: false,
  // 背景の黒さは ① の初期値と同じ
  blackBg: 100,
  ...o,
});

const ALL6: Angle[] = ['front', 'obliqueL', 'obliqueR', 'profileL', 'profileR', 'aori'];

/**
 * 初めから入っている型。
 * clinics は「主に使う院」。初めから入っている型は、ほかの院でも下の方に出す（typestore の listTypes）。
 */
export const BUILTIN_TYPES: readonly CaseType[] = [
  builtin('campaign', 'キャンペーンの小窓', 'split', 810, 1080, {
    label: CORNER_TR,
    angles: ['profileL'],
    clinics: [],
    note: '7 周年などの小窓。Canva の写真欄 424×565・599×779 など（3:4）を測った',
  }),
  builtin('catalog-pair', 'カタログのペア', 'pair', 1080, 806, {
    angles: ['front'],
    clinics: ['ginza'],
    note: '鼻整形カタログの写真欄 1027×766（4:3）を測った。Before / After は Canva で重ねる',
  }),
  builtin('catalog-rows', 'カタログの 2 段', 'pair', 1080, 496, {
    angles: ['obliqueL', 'profileL'],
    clinics: ['ginza'],
    note: '鼻整形カタログ 2 枚目の写真欄 980×445（約 2.2:1）を測った。斜めと横で 1 枚ずつ',
  }),
  builtin('face-pair', '顔の比較ペア', 'pair', 1080, 1080, {
    label: CORNER_BL,
    angles: ALL6,
    clinics: ['shinjuku', 'ikebukuro', 'osaka', 'fukuoka'],
    note: '正方形 1080×1080。以前の 1080×1012 は投稿ごとの揺れなので、正方形にそろえた',
  }),
  builtin('story-lr', 'ストーリーの左右', 'split', 540, 520, {
    label: BOX,
    angles: ['front'],
    clinics: ['ginza', 'osaka'],
    note: 'ストーリーの写真欄 540×520 を測った。左右に並べる',
  }),
  builtin('story-tb', 'ストーリーの上下', 'split', 1080, 534, {
    label: BOX,
    angles: ['front'],
    clinics: ['ginza', 'osaka'],
    note: 'ストーリーの写真欄 1080×534（2:1）を測った。目元のアップを上下に並べる',
  }),
  builtin('part-pair', '部位アップ・ペア', 'pair', 1080, 540, {
    angles: ['front'],
    clinics: ['fukuoka', 'ikebukuro'],
    note: 'アップを左右に並べて 1 枚（1 マスは正方形）',
  }),
  builtin('part-split', '部位アップ・別々', 'split', 1080, 534, {
    angles: ['front'],
    clinics: ['shinjuku'],
    note: '同じアップを術前・術後で別々のファイル（横長 2:1）',
  }),
  builtin('concern-card', '悩み別カードのペア', 'pair', 1080, 948, {
    angles: ['front'],
    clinics: ['fukuoka'],
    note: '鼻のお悩み別 4 マスの 1 マス 427×375（8:7）をインスタから測った',
  }),
  builtin('reel-pair', 'リールの小窓ペア', 'pair', 1080, 750, {
    label: BAND,
    angles: ['front', 'profileL'],
    clinics: ['osaka'],
    note: 'リールの小窓 片方 277×388（約 5:7）をインスタから測った',
  }),
];

export const builtinType = (id: string): CaseType | undefined => BUILTIN_TYPES.find((t) => t.id === id);

/* ---------- 型のデータに入らない、初めから入っている型だけの決まり ---------- */

/** 寄る部位の初期値（CaseType に部位の欄がないので、ここで持つ） */
export const BUILTIN_PART: Readonly<Record<string, Part>> = {
  'story-tb': 'eyes',
  'part-pair': 'eyes',
  'part-split': 'eyes',
  'concern-card': 'nose',
};
/** 部位に合う向き */
export const PART_ANGLES: Readonly<Record<Part, Angle[]>> = {
  eyes: ['front'],
  mouth: ['front'],
  nose: ['front'],
  chin: ['profileL'],
};
/** 向きを 1 つだけ選ぶ型。前にあるものから、写真がそろっているものを使う */
export const BUILTIN_PICK_ONE: Readonly<Record<string, Angle[]>> = {
  campaign: ['profileL', 'profileR', 'obliqueL', 'obliqueR', 'front'],
};

/* ---------- 院ごとの並び ---------- */

/** 上に出す型（院の id は profile.ts と同じ） */
export const TOP_TYPES: Readonly<Record<string, string[]>> = {
  ginza: ['campaign', 'catalog-pair', 'story-lr'],
  shinjuku: ['part-split', 'campaign', 'face-pair'],
  ikebukuro: ['campaign', 'face-pair', 'part-pair'],
  osaka: ['reel-pair', 'campaign', 'face-pair'],
  fukuoka: ['concern-card', 'part-pair', 'campaign'],
};

/** 初めから入っている型の並びの初期値：上に出す型 → その院が主に使う型 → ほかの型 */
export function defaultOrder(clinicId?: string): string[] {
  const top = (clinicId && TOP_TYPES[clinicId]) || [];
  const main = clinicId ? BUILTIN_TYPES.filter((t) => t.clinics.includes(clinicId)).map((t) => t.id) : [];
  return [...new Set([...top, ...main, ...BUILTIN_TYPES.map((t) => t.id)])];
}
