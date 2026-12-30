/**
 * 型と写真から作品を作る（写真の自動入れ）。
 * 型の向きの順に、同じ向きの術前・術後を組んで写真欄に入れる。合う写真がない欄は空のままにする。
 */
import { boardPenalty, framePenalty, makePairs, wholeFace, type Angle, type Pair, type Shot } from '../classify';
import { wordOf, type LabelWord } from '../finish';
import { clinics } from '../profile';
import type { Part } from '../render';
import { BUILTIN_PART, BUILTIN_PICK_ONE, PART_ANGLES } from './catalog';
import { findLayer, newDoc, newLayer, newPage, uid, updateLayers } from './model';
import type { CaseType, CaseTypeSlot, Doc, Mode, Page, PhotoLabel, PhotoLayer } from './types';

export interface ShotSet {
  before: Shot[];
  after: Shot[];
}
export interface FillOptions {
  /** 作品の名前（省略時は型の名前） */
  name?: string;
  mode?: Mode;
  /** 院。ラベルの言葉づかい・形をこの院の設定にする */
  clinicId?: string;
  /** 言葉づかいを直接決める（院の設定より優先） */
  labelWord?: LabelWord;
  /** 術後の表記（prompt.ts の afterLabel。例 AFTER 6M）。省略時は AFTER */
  afterLabel?: string;
  beforeLabel?: string;
  /** 向きを選び直す（省略時は型の向き） */
  angles?: Angle[];
  /** 寄る部位（省略時は型の初期値。null で顔全体） */
  part?: Part | null;
  /** 術前・術後の色をそろえる強さ 0〜1 */
  colorMatch?: number;
  /** 写真が 1 枚も入らなかったページを作らない（全部空なら 1 組だけ残す） */
  dropEmptyPages?: boolean;
  /** 左右ペアの真ん中に › を入れる（悩み別カード） */
  chevron?: boolean;
  patientPath?: string;
}

const usable = (list: Shot[]) => list.filter((s) => !s.skip);
const mirror = (a: Angle): Angle => (a.endsWith('L') ? `${a.slice(0, -1)}R` : a.endsWith('R') ? `${a.slice(0, -1)}L` : a) as Angle;

/** その向きに入れる写真。組める相手がいなければ、ある方だけ */
type Picks = (angle: Angle, part?: Part | null) => { before: Shot | null; after: Shot | null };
function picker(shots: ShotSet): Picks {
  const before = usable(shots.before);
  const after = usable(shots.after);
  const make = (whole: boolean) => {
    const pairs = new Map<Angle, Pair>(makePairs(before, after, whole).map((p) => [p.angle, p]));
    const cost = (s: Shot) => boardPenalty(s) + (whole ? framePenalty(s) : 0);
    const first = (list: Shot[], a: Angle) => list.filter((s) => s.angle === a).sort((x, y) => cost(x) - cost(y))[0] ?? null;
    return (a: Angle) => {
      const p = pairs.get(a);
      return p ? { before: p.before, after: p.after } : { before: first(before, a), after: first(after, a) };
    };
  };
  // 顔全体の欄と、部位に寄る欄では、向いている写真が違う（寄る欄は寄って撮った写真でよい）
  const face = make(true);
  let close: ReturnType<typeof make> | null = null;
  return (a, part) => (wholeFace(part) ? face(a) : (close ??= make(false))(a));
}

/**
 * 作るページの向き。
 * 初めから入っている型は左右どちら向きかを決めていないので、写真がそろっている側を使う。自分で作った型は決めたとおり。
 */
export function anglesFor(type: CaseType, shots: ShotSet, o: Pick<FillOptions, 'angles' | 'part'> = {}): Angle[] {
  return chooseAngles(type, picker(shots), o);
}
function chooseAngles(type: CaseType, pick: Picks, o: Pick<FillOptions, 'angles' | 'part'>): Angle[] {
  if (o.angles?.length) return o.angles;
  if (!type.builtin) return type.angles;
  const part = partOf(type, o);
  const score = (list: Angle[]) => list.map((a) => pick(a, part)).reduce((n, p) => n + (p.before && p.after ? 100 : p.before || p.after ? 1 : 0), 0);
  const best = (lists: Angle[][]) => lists.reduce((m, l) => (score(l) > score(m) ? l : m));
  const choices = BUILTIN_PICK_ONE[type.id];
  if (choices) return best(choices.map((a) => [a]));
  const base = o.part && BUILTIN_PART[type.id] ? PART_ANGLES[o.part] : type.angles;
  return best([base, base.map(mirror)]);
}

/** 型の寄る部位（指定があればそれ、なければ初めからの型の初期値。写真欄ごとの部位は slot.part） */
const partOf = (type: CaseType, o: Pick<FillOptions, 'part'>): Part | null => (o.part !== undefined ? o.part : ((type.builtin && BUILTIN_PART[type.id]) || null));

/** 写真に入れる言葉（院の言葉づかい） */
export function labelTextFor(role: 'before' | 'after', o: Pick<FillOptions, 'clinicId' | 'labelWord' | 'afterLabel' | 'beforeLabel'> = {}): string {
  const word = o.labelWord || clinics.find((c) => c.id === o.clinicId)?.labelWord || 'en';
  return wordOf(word, role === 'before' ? (o.beforeLabel ?? 'BEFORE') : (o.afterLabel ?? 'AFTER'));
}
function labelFor(type: CaseType, role: 'before' | 'after', o: FillOptions): PhotoLabel | null {
  if (!type.label) return null;
  const pill = type.builtin && type.label.style === 'corner' && clinics.find((c) => c.id === o.clinicId)?.labelShape === 'pill';
  return { text: labelTextFor(role, o), ...type.label, ...(pill ? { style: 'box' as const, bandColor: type.label.bandColor ?? 'rgba(20,24,28,.72)' } : {}) };
}

/** 同じ向きを入れる写真欄の組（同じ pairId。pairId のない前後は 1 組、単体は 1 枚ずつ） */
const unitKey = (s: CaseTypeSlot, i: number) => s.pairId ?? (s.role === 'single' ? `single-${i}` : 'pair');

export function docFromType(type: CaseType, shots: ShotSet, o: FillOptions = {}): Doc {
  const pick = picker(shots);
  const angles = chooseAngles(type, pick, o);
  const typePart = partOf(type, o);

  // 向きが決まっていない組に、向きを順番に入れていく。1 回で入りきらなければ、同じ形のページをくり返す
  const free = [...new Set(type.slots.flatMap((s, i) => (s.angleHint ? [] : [unitKey(s, i)])))];
  const rounds = free.length ? Math.max(1, Math.ceil(angles.length / free.length)) : 1;

  const sets: { pages: Page[]; filled: boolean }[] = [];
  for (let r = 0; r < rounds; r++) {
    const pairIds = new Map<string, string>();
    let filled = false;
    const layers = type.slots.map((s, i): PhotoLayer => {
      const key = unitKey(s, i);
      const angle: Angle | undefined = s.angleHint ?? angles[r * free.length + free.indexOf(key)];
      // 写真欄に部位が決めてあればそれ（自分で作った型）。画面で選び直したときはそちらを優先
      const part = o.part !== undefined ? o.part : (s.part ?? typePart);
      const p = angle ? pick(angle, part) : { before: null, after: null };
      const side = s.role !== 'single' ? s.role : p.after || !p.before ? 'after' : 'before';
      const shot = p[side];
      if (shot) filled = true;
      if (s.role !== 'single' && !pairIds.has(key)) pairIds.set(key, uid());
      const at = type.arrangement === 'split' ? { x: 0, y: 0 } : { x: s.x, y: s.y };
      return newLayer('photo', type, {
        ...at,
        w: s.w,
        h: s.h,
        shotId: shot?.id ?? null,
        role: s.role,
        ...(angle ? { angleHint: angle } : {}),
        ...(pairIds.has(key) ? { pairId: pairIds.get(key)! } : {}),
        part,
        blurEyes: type.blurEyes,
        blackBg: type.blackBg,
        ...(type.clear ? { clear: true } : {}),
        ...(o.colorMatch !== undefined ? { colorMatch: Math.min(1, Math.max(0, o.colorMatch)) } : {}),
        label: labelFor(type, side, o),
      });
    });
    let pages: Page[];
    if (type.arrangement === 'split') pages = layers.map((l) => ({ ...newPage(l.w, l.h, type.clear ? null : '#000000'), layers: [l] }));
    else {
      const page = newPage(type.w, type.h, type.clear ? null : type.gap ? type.gap.color : '#000000');
      page.layers = [...layers, ...(o.chevron ? chevrons(layers, type) : [])];
      pages = [page];
    }
    sets.push({ pages, filled });
  }
  const kept = o.dropEmptyPages ? sets.filter((s) => s.filled) : sets;
  return newDoc(o.mode ?? 'assistant', o.name ?? type.name, {
    pages: (kept.length ? kept : sets.slice(0, 1)).flatMap((s) => s.pages),
    typeId: type.id,
    clinicId: o.clinicId,
    patientPath: o.patientPath,
  });
}

/** 左右に並んだ術前・術後の境目に › を置く */
function chevrons(layers: PhotoLayer[], type: CaseType) {
  return layers
    .filter((b) => b.role === 'before')
    .flatMap((b) => {
      const a = layers.find((l) => l.role === 'after' && l.pairId === b.pairId);
      if (!a || a.x < b.x + b.w - 1) return [];
      const h = Math.round(Math.min(b.w, b.h) * 0.12);
      const w = Math.round(h * 0.6);
      const x = Math.round((b.x + b.w + a.x - w) / 2);
      const y = Math.round(b.y + (b.h - h) / 2);
      return [newLayer('shape', type, { shape: 'chevron', x, y, w, h, fill: null, stroke: { width: Math.max(2, Math.round(h * 0.12)), color: '#ffffff' } })];
    });
}

/** 写真欄の写真を入れ替える（null で空にする）。動かした位置は戻し、ぼかし・ラベル・色味などはそのまま */
export function swapShot(doc: Doc, layerId: string, shotId: string | null): Doc {
  const l = findLayer(doc, layerId)?.layer;
  if (!l || l.kind !== 'photo' || l.shotId === shotId) return doc;
  return updateLayers(doc, layerId, { shotId, adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 }, blurs: undefined });
}
