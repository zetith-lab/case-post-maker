/**
 * 型の保存：自分で作った型・隠した型・院ごとの並び（CaseTypeFile）。
 *
 * 前半は CaseTypeFile を受け取って新しい CaseTypeFile を返す関数、後半の TypeStore はそれを保存先につなぐもの。
 * 保存先はアダプタで差し替える（初めはこの端末の localStorage。Dropbox の 型.json は dropboxTypeAdapter に読み書きの関数を渡す）。
 */
import { ANGLES, type Angle } from '../classify';
import { BUILTIN_TYPES, TOP_TYPES, builtinType, defaultOrder } from './catalog';
import { findPage, isObj, normalizeLabelStyle, toNum, uid } from './model';
import type { CaseType, CaseTypeFile, CaseTypeSlot, Doc, Page, PhotoLayer } from './types';

/* ---------- 読み込んだ JSON を確かめる ---------- */

const MIN_SIDE = 16;
const MAX_SIDE = 8000;
const stamp = () => new Date().toISOString();
const isStr = (x: unknown): x is string => typeof x === 'string' && x !== '';
const strings = (x: unknown): string[] => [...new Set(Array.isArray(x) ? x.filter(isStr) : [])];
const isAngle = (x: unknown): x is Angle => ANGLES.includes(x as Angle);
const PARTS = ['eyes', 'mouth', 'nose', 'chin'] as const;
const isPart = (x: unknown): x is (typeof PARTS)[number] => PARTS.includes(x as (typeof PARTS)[number]);
const side = (x: unknown): x is number => typeof x === 'number' && x >= MIN_SIDE && x <= MAX_SIDE;

export const emptyTypeFile = (): CaseTypeFile => ({ v: 1, types: [], hiddenBuiltins: [], order: {}, updatedAt: stamp() });

/** 自分で作った型として使えるか確かめる。大きさ・写真欄・組み方が壊れていれば null、細かい項目は初期値で補う */
export function normalizeCaseType(x: unknown): CaseType | null {
  if (!isObj(x) || !isStr(x.id) || builtinType(x.id) || !side(x.w) || !side(x.h)) return null;
  if (x.arrangement !== 'one' && x.arrangement !== 'split') return null;
  if (!Array.isArray(x.slots) || !x.slots.length) return null;
  const slots: CaseTypeSlot[] = [];
  for (const s of x.slots as unknown[]) {
    if (!isObj(s)) return null;
    const { x: sx, y: sy, w, h, role } = s;
    if (![sx, sy].every((n) => typeof n === 'number' && Number.isFinite(n)) || !side(w) || !side(h)) return null;
    if (role !== 'before' && role !== 'after' && role !== 'single') return null;
    slots.push({ x: sx as number, y: sy as number, w, h, role, ...(isStr(s.pairId) ? { pairId: s.pairId } : {}), ...(isAngle(s.angleHint) ? { angleHint: s.angleHint } : {}), ...(isPart(s.part) ? { part: s.part } : {}) });
  }
  const angles = [...new Set(Array.isArray(x.angles) ? x.angles.filter(isAngle) : [])];
  return {
    id: x.id,
    name: isStr(x.name) ? x.name : '名前のない型',
    builtin: false,
    arrangement: x.arrangement,
    w: Math.round(x.w),
    h: Math.round(x.h),
    slots,
    label: normalizeLabelStyle(x.label),
    blurEyes: x.blurEyes === true,
    blackBg: toNum(x.blackBg, 0, 0, 100),
    ...(isObj(x.gap) ? { gap: { size: toNum(x.gap.size, 0, 0, 400), color: x.gap.color === null ? null : isStr(x.gap.color) && /^#[0-9a-f]{6}$/i.test(x.gap.color) ? x.gap.color : '#ffffff' } } : {}),
    ...(x.clear === true ? { clear: true } : {}),
    angles: angles.length ? angles : ['front'],
    clinics: strings(x.clinics),
    ...(isStr(x.use) ? { use: x.use } : {}),
    ...(isStr(x.note) ? { note: x.note } : {}),
    ...(x.hidden === true ? { hidden: true } : {}),
  };
}

/** 型.json の中身として読む。型.json ではないもの・新しすぎる版は null。壊れた型は捨てる */
export function parseTypeFile(x: unknown): CaseTypeFile | null {
  if (!isObj(x) || x.v !== 1 || !Array.isArray(x.types)) return null;
  const types = new Map<string, CaseType>();
  for (const t of x.types) {
    const ok = normalizeCaseType(t);
    if (ok && !types.has(ok.id)) types.set(ok.id, ok);
  }
  const order: Record<string, string[]> = {};
  if (isObj(x.order)) for (const [c, ids] of Object.entries(x.order)) if (Array.isArray(ids)) order[c] = strings(ids);
  return {
    v: 1,
    types: [...types.values()],
    hiddenBuiltins: strings(x.hiddenBuiltins).filter((id) => builtinType(id)),
    order,
    updatedAt: isStr(x.updatedAt) ? x.updatedAt : stamp(),
  };
}

/* ---------- 一覧・作る・直す・消す ---------- */

/**
 * 型の一覧。院を渡すとその院の並び順。
 * - 初めから入っている型はどの院でも出す（主に使う型が上、ほかはその下）
 * - 自分で作った型は clinics の院だけ（空なら全院）
 * - 並びを決めていない型：自分で作った型は「上に出す型」のすぐ下、初めから入っている型はその下
 */
export function listTypes(file: CaseTypeFile, clinicId?: string, o: { includeHidden?: boolean } = {}): CaseType[] {
  const own = file.types.filter((t) => !clinicId || !t.clinics.length || t.clinics.includes(clinicId));
  const all = new Map<string, CaseType>([
    ...own.map((t) => [t.id, t] as const),
    ...BUILTIN_TYPES.map((t) => [t.id, file.hiddenBuiltins.includes(t.id) ? { ...t, hidden: true } : t] as const),
  ]);
  const head = clinicId ? (file.order[clinicId] ?? TOP_TYPES[clinicId] ?? []) : [];
  const ids = new Set([...head, ...own.map((t) => t.id), ...defaultOrder(clinicId)]);
  return [...ids].map((id) => all.get(id)).filter((t): t is CaseType => !!t && (!!o.includeHidden || !t.hidden));
}
export const findType = (file: CaseTypeFile, id: string): CaseType | undefined => file.types.find((t) => t.id === id) ?? builtinType(id);

export type NewCaseType = Omit<CaseType, 'id' | 'builtin'>;
const edit = (file: CaseTypeFile, p: Partial<CaseTypeFile>): CaseTypeFile => ({ ...file, ...p, updatedAt: stamp() });

/** 自分の型を足す。大きさなどが正しくなければエラー */
export function createType(file: CaseTypeFile, init: NewCaseType): { file: CaseTypeFile; type: CaseType } {
  const type = normalizeCaseType({ ...init, id: `t-${uid()}` });
  if (!type) throw new Error(`型の大きさか写真欄が正しくありません（幅・高さは ${MIN_SIDE}〜${MAX_SIDE}）`);
  return { file: edit(file, { types: [...file.types, type] }), type };
}
/** 自分で作った型を直す（初めから入っている型は直せない。createType で写しを作る） */
export function updateType(file: CaseTypeFile, id: string, patch: Partial<NewCaseType>): CaseTypeFile {
  const cur = file.types.find((t) => t.id === id);
  if (!cur) throw new Error(builtinType(id) ? '初めから入っている型は直せません。写しを作ってから直してください' : '型が見つかりません');
  const next = normalizeCaseType({ ...cur, ...patch, id });
  if (!next) throw new Error(`型の大きさか写真欄が正しくありません（幅・高さは ${MIN_SIDE}〜${MAX_SIDE}）`);
  return edit(file, { types: file.types.map((t) => (t.id === id ? next : t)) });
}
/** 隠す・また出す（どちらの型でも） */
export function setTypeHidden(file: CaseTypeFile, id: string, hidden: boolean): CaseTypeFile {
  if (builtinType(id)) return edit(file, { hiddenBuiltins: [...file.hiddenBuiltins.filter((x) => x !== id), ...(hidden ? [id] : [])] });
  return updateType(file, id, { hidden });
}
/** 消す。初めから入っている型は消せないので隠す */
export function deleteType(file: CaseTypeFile, id: string): CaseTypeFile {
  if (builtinType(id)) return setTypeHidden(file, id, true);
  const order = Object.fromEntries(Object.entries(file.order).map(([c, ids]) => [c, ids.filter((x) => x !== id)]));
  return edit(file, { types: file.types.filter((t) => t.id !== id), order });
}
/** 院の一覧（隠したものを除いた並び）の中で動かす */
export function moveType(file: CaseTypeFile, clinicId: string, id: string, toIndex: number): CaseTypeFile {
  const shown = listTypes(file, clinicId).map((t) => t.id);
  const from = shown.indexOf(id);
  const to = Math.min(shown.length - 1, Math.max(0, Math.round(toIndex)));
  if (from < 0 || from === to) return file;
  shown.splice(to, 0, shown.splice(from, 1)[0]);
  // 隠した型は、また出したときに元のあたりに戻るよう、すぐ前にあった型（動かした型は除く）の後ろに置く
  const order: string[] = shown.slice();
  let prev = -1;
  const others = listTypes(file, clinicId, { includeHidden: true }).filter((t) => t.id !== id || t.hidden);
  for (const t of others) {
    if (t.hidden) order.splice(prev + 1, 0, t.id);
    prev = order.indexOf(t.id);
  }
  return edit(file, { order: { ...file.order, [clinicId]: order } });
}
/** 院の並びを初めの状態に戻す */
export function resetOrder(file: CaseTypeFile, clinicId: string): CaseTypeFile {
  const { [clinicId]: _, ...order } = file.order;
  return edit(file, { order });
}
/** 2 つの型.json を合わせる（読み込み・端末の中の型を Dropbox へ移すとき）。同じ id は add の方、並びは base にある院はそのまま */
export function mergeTypeFiles(base: CaseTypeFile, add: CaseTypeFile): CaseTypeFile {
  const types = new Map(base.types.map((t) => [t.id, t]));
  for (const t of add.types) types.set(t.id, t);
  return edit(base, {
    types: [...types.values()],
    hiddenBuiltins: [...new Set([...base.hiddenBuiltins, ...add.hiddenBuiltins])],
    order: { ...add.order, ...base.order },
  });
}

/* ---------- この形を型にする ---------- */

const photosOf = (p: Page) => p.layers.filter((l): l is PhotoLayer => l.kind === 'photo' && !l.hidden);

/**
 * 今の作品のページから型を作る（保存はしない。名前などを直して createType に渡す）。
 * 大きさ・写真欄・ラベル・ぼかし・背景の黒さ・向きを引き継ぐ。文字や図形は型に入らない。写真欄がなければ null。
 */
export function typeFromLayout(doc: Doc, pageId: string, o: { name?: string; clinics?: string[]; note?: string } = {}): NewCaseType | null {
  const page = findPage(doc, pageId);
  if (!page) return null;
  const here = photosOf(page);
  if (!here.length) return null;
  const round = (l: PhotoLayer, x: number, y: number): CaseTypeSlot => ({
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(l.w),
    h: Math.round(l.h),
    role: l.role,
    ...(l.pairId ? { pairId: l.pairId } : {}),
    ...(l.part ? { part: l.part } : {}),
  });
  // 術前と術後が別々のページに分かれている（別々のファイルの型から作った作品）
  const mates = here.length === 1 && here[0].pairId ? doc.pages.flatMap((p) => photosOf(p).map((l) => ({ p, l }))).filter(({ l }) => l.pairId === here[0].pairId) : [];
  const split = mates.some(({ l }) => l.role === 'before') && mates.some(({ l }) => l.role === 'after');
  const layers = split ? (['before', 'after'] as const).map((r) => mates.find(({ l }) => l.role === r)!.l) : here;
  // 別々のファイルでは、写真欄の大きさがそのままファイルの大きさになる
  let slots = layers.map((l) => (split ? round(l, 0, 0) : round(l, l.x, l.y)));

  const hints = [...new Set(layers.map((l) => l.angleHint).filter(isAngle))];
  let angles = hints;
  if (hints.length > 1) slots = slots.map((s, i) => ({ ...s, ...(layers[i].angleHint ? { angleHint: layers[i].angleHint } : {}) }));
  else {
    // 同じ形のページが続いていれば、その向きも順番どおりに引き継ぐ
    const same = doc.pages.filter((p) => p.w === page.w && p.h === page.h && photosOf(p).length === here.length);
    angles = [...new Set(same.flatMap((p) => photosOf(p).map((l) => l.angleHint)).filter(isAngle))];
  }
  // ペアの id を短い名前に付け直す
  const pairs = [...new Set(slots.map((s) => s.pairId).filter(isStr))];
  slots = slots.map((s) => (s.pairId ? { ...s, pairId: `p${pairs.indexOf(s.pairId) + 1}` } : s));

  const labelled = layers.find((l) => l.label)?.label;
  const { text: _, ...label } = labelled ?? { text: '' };
  return {
    name: o.name ?? `${doc.name} の形`,
    arrangement: split ? 'split' : 'one',
    w: split ? slots[0].w : page.w,
    h: split ? slots[0].h : page.h,
    slots,
    label: labelled ? (label as CaseType['label']) : null,
    blurEyes: layers.some((l) => l.blurEyes),
    blackBg: Math.max(...layers.map((l) => l.blackBg)),
    angles: angles.length ? angles : ['front'],
    clinics: o.clinics ?? (doc.from.clinicId ? [doc.from.clinicId] : []),
    ...(o.note ? { note: o.note } : {}),
  };
}

/* ---------- ファイルへの書き出し・読み込み ---------- */

export const TYPE_FILE_NAME = '型.json';
export const exportTypes = (file: CaseTypeFile): Blob => new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
/** 書き出したファイルを読む。型のファイルでなければエラー */
export function readTypesText(text: string): CaseTypeFile {
  let file: CaseTypeFile | null = null;
  try {
    file = parseTypeFile(JSON.parse(text.replace(/^﻿/, '')));
  } catch {
    /* 下でまとめて知らせる */
  }
  if (!file) throw new Error('型のファイルとして読めませんでした');
  return file;
}

/* ---------- 保存先 ---------- */

export interface TypeStoreAdapter {
  /** まだファイルがなければ null。通信などで読めないときは例外（null を返すと、空から書き直してしまう） */
  read(): Promise<CaseTypeFile | null>;
  write(f: CaseTypeFile): Promise<void>;
}

export const TYPES_KEY = 'aligne-types-v1';
/** この端末の中（初めの保存先） */
export const localTypeAdapter: TypeStoreAdapter = {
  async read() {
    try {
      return JSON.parse(localStorage.getItem(TYPES_KEY) ?? 'null');
    } catch {
      return null;
    }
  },
  async write(f) {
    localStorage.setItem(TYPES_KEY, JSON.stringify(f));
  },
};
/** Dropbox の 症例写真/_Aligne/型.json。dropbox.ts の readAligneJson・writeAligneJson を渡す */
export const dropboxTypeAdapter = (io: { read(name: string): Promise<unknown>; write(name: string, obj: unknown): Promise<unknown> }): TypeStoreAdapter => ({
  read: async () => ((await io.read(TYPE_FILE_NAME)) ?? null) as CaseTypeFile | null,
  write: async (f) => void (await io.write(TYPE_FILE_NAME, f)),
});

/** 型の一覧と保存をまとめたもの。画面はこれを使う */
export class TypeStore {
  private cur = emptyTypeFile();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private adapter: TypeStoreAdapter = localTypeAdapter) {}

  /** いまの中身（load か変更のあと） */
  get file(): CaseTypeFile {
    return this.cur;
  }
  /** 保存先から読み直す */
  load(): Promise<CaseTypeFile> {
    return this.run(async () => (this.cur = await this.fetch()));
  }
  list(clinicId?: string, o?: { includeHidden?: boolean }): CaseType[] {
    return listTypes(this.cur, clinicId, o);
  }
  find(id: string): CaseType | undefined {
    return findType(this.cur, id);
  }
  async create(init: NewCaseType): Promise<CaseType> {
    let made!: CaseType;
    await this.change((f) => {
      const r = createType(f, init);
      made = r.type;
      return r.file;
    });
    return made;
  }
  update(id: string, patch: Partial<NewCaseType>) {
    return this.change((f) => updateType(f, id, patch));
  }
  remove(id: string) {
    return this.change((f) => deleteType(f, id));
  }
  setHidden(id: string, hidden: boolean) {
    return this.change((f) => setTypeHidden(f, id, hidden));
  }
  move(clinicId: string, id: string, toIndex: number) {
    return this.change((f) => moveType(f, clinicId, id, toIndex));
  }
  resetOrder(clinicId: string) {
    return this.change((f) => resetOrder(f, clinicId));
  }
  export(): Blob {
    return exportTypes(this.cur);
  }
  /** 書き出したファイルを読み込んで足す。形が違えばエラー */
  async import(file: Blob) {
    const add = readTypesText(await file.text());
    return this.change((f) => mergeTypeFiles(f, add));
  }
  /** 保存先を替える（Dropbox に書けるようになったとき）。merge なら今の型を新しい保存先に足す */
  async use(adapter: TypeStoreAdapter, o: { merge?: boolean } = {}) {
    const before = this.cur;
    const old = this.adapter;
    this.adapter = adapter;
    try {
      return await (o.merge ? this.change((f) => mergeTypeFiles(f, before)) : this.load());
    } catch (e) {
      this.adapter = old;
      throw e;
    }
  }

  /** 同じ院のほかの Mac の変更を消さないよう、読み直してから変えて書く。読めないときは書かない */
  change(f: (file: CaseTypeFile) => CaseTypeFile): Promise<CaseTypeFile> {
    return this.run(async () => {
      const now = await this.fetch();
      const next = f(now);
      if (next !== now) await this.adapter.write(next);
      return (this.cur = next);
    });
  }
  private async fetch(): Promise<CaseTypeFile> {
    const raw: unknown = await this.adapter.read();
    if (raw === null || raw === undefined) return emptyTypeFile();
    const file = parseTypeFile(raw);
    if (!file) throw new Error('型.json を読めませんでした。中身が壊れているか、新しい Aligne で作られています');
    return file;
  }
  /** 続けて押しても順番に 1 つずつ */
  private run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.queue.then(job, job);
    this.queue = p.catch(() => undefined);
    return p;
  }
}
