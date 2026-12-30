/**
 * ② アシスタントの状態：読み込んだ撮影回・選んだ型・作品・取り消しの履歴・続きの記録・型の保存先。
 * 画面（types.ts・photos.ts など）はここの S を読み、変えたら commit() で 1 手にする。
 */
import { ANGLES, type Angle, type Shot } from '../classify';
import { anglesFor, docFromType, labelTextFor, swapShot, type FillOptions } from '../doc/autofill';
import { updateLayers } from '../doc/model';
import { clearRenderCache } from '../doc/render';
import { dropboxTypeAdapter, localTypeAdapter, TypeStore } from '../doc/typestore';
import type { CaseType, Doc, Page, PhotoLabel, PhotoLayer, RenderCtx } from '../doc/types';
import * as dbx from '../dropbox';
import * as PF from '../profile';
import { drop, inTurn } from '../prefetch';
import type { Part } from '../render';
import { postOpen } from './post-key';
import { toast } from '../ui/motion';
import { cellsFor, FREE_N, layOut, nameOf, recipeOf, type Recipe } from './recipe';
import { fakeRound } from './sample-face';

export type Mode = 'moriya' | 'assistant' | 'manual';
export interface Round {
  name: string;
  /** 写真に入れる表記（BEFORE / AFTER 1M など） */
  label: string;
  isBefore: boolean;
  shots: Shot[];
}
export interface Recent {
  p: dbx.Patient;
  at: string;
  /** ① で最後に作ったもの */
  last?: string;
  /** ② で最後に作ったもの */
  lastA?: string;
}

/** main.ts から借りるもの */
export interface Host {
  app: HTMLElement;
  base: string;
  setScreen(s: string): () => void;
  screen(): string;
  models(): 'loading' | 'ready' | 'error';
  loadPhoto(file: File, max: number, rot?: 0 | 90 | 180 | 270): Promise<HTMLCanvasElement>;
  /** 写真を解析して撮影回に入れる（読めない写真は入らない） */
  analyze(round: Round, files: File[], fetchFull: (() => Promise<File>)[], onEach: () => void): Promise<void>;
  roundLabel(name: string, isBefore: boolean): string;
  recent(): Recent[];
  pushRecent(p: dbx.Patient, o?: { last?: string; lastA?: string }): void;
  dateLabel(iso: string): string;
  /** ① の途中の作業（なければ null）。絵は、写真がまだメモリにあるときだけ */
  moriyaWork(path: string): { at: string; text: string; art: { label: string; canvas: HTMLCanvasElement; use: boolean }[] } | null;
  stockCount(): number;
  /** ① で開いている写真を手放す（② で患者を読み込む前。続きの記録は残る） */
  release(): void;
  go: {
    top(): void;
    moriya(p: dbx.Patient, resume?: boolean): void;
    local(): void;
    profiles(): void;
    templates(): void;
    logos(): void;
    master(): void;
    prompt(): void;
    stock(): void;
  };
}
export let host: Host;
export const setHost = (h: Host) => (host = h);

/* ---------- 前回の入口と院（この端末が覚える） ---------- */
const EKEY = 'aligne-entry-v1';
/** TOP の入口。save（ダウンロード）は写真を取り出すだけで、作品は作らない。post（守屋先生モード）は鍵を入れた端末だけに出る */
export type Entry = Exclude<Mode, 'moriya'> | 'save' | 'post';
export const entry: { mode: Entry; clinicId: string; dropbox: boolean } = { mode: 'assistant', clinicId: '', dropbox: true };
try {
  const e = JSON.parse(localStorage.getItem(EKEY) || '{}');
  if (e.mode === 'moriya') e.mode = 'assistant'; // 前の「シンプル」は、アシスタントと 1 つにまとめた
  if (['assistant', 'manual', 'save'].includes(e.mode) || (e.mode === 'post' && postOpen())) entry.mode = e.mode;
  if (PF.clinics.some((c) => c.id === e.clinicId)) entry.clinicId = e.clinicId;
  if (e.dropbox === false) entry.dropbox = false;
} catch {
  /* 覚えていなければ ① から */
}
export function setEntry(p: Partial<typeof entry>) {
  Object.assign(entry, p);
  try {
    localStorage.setItem(EKEY, JSON.stringify(entry));
  } catch {
    /* 覚えられなくても動く */
  }
}
export const clinicName = (id = entry.clinicId) => PF.clinics.find((c) => c.id === id)?.name ?? '';

/** ② は選んでいる院、①・③ は「院・医師」で選んでいる院の Dropbox の場所を使う */
export function useRoot() {
  const c = entry.mode === 'assistant' ? PF.clinics.find((x) => x.id === entry.clinicId) : undefined;
  dbx.setRootOverride(c?.root || PF.activeClinic().root);
}

/* ---------- いまの作業 ---------- */
export interface Load {
  done: number;
  all: number;
  failed: { round: number; entry: dbx.Entry }[];
  /** Dropbox につながらないなど、まとめて失敗した理由 */
  error: string;
  stop: boolean;
}
export interface Opts {
  /** 向き・寄る部位を選び直したとき（undefined = 型のまま） */
  angles?: Angle[];
  part?: Part | null;
  /** 術後の回（rounds の番号） */
  after: number;
  /** 経過の表記（AFTER 1M など） */
  afterLabel: string;
  /** 画面で打ち直した術後の表記。打ったとおりに入れる（院の言葉づかいに直さない） */
  word?: string;
  /** 画面で打ち直した術前の表記 */
  wordB?: string;
}
interface Snap { doc: Doc; off: string[]; o: Opts; type: CaseType }

export const S = {
  patient: null as dbx.Patient | null,
  /** Dropbox の撮影回の名前（端末の写真から作っているときは空） */
  sessions: [] as string[],
  rounds: [] as Round[],
  type: null as CaseType | null,
  doc: null as Doc | null,
  o: { after: -1, afterLabel: 'AFTER' } as Opts,
  /** 書き出さない組（組の 1 ページ目の id） */
  off: new Set<string>(),
  /** 選んでいる写真（レイヤーの id） */
  sel: null as string | null,
  hist: [] as Snap[],
  hi: -1,
  load: null as Load | null,
};

/** 撮影回の短い名前（術前・術直後・術後 1M） */
export const roundWord = (label: string) => (label === 'BEFORE' ? '術前' : label === 'JUST AFTER' ? '術直後' : `術後 ${label.replace(/^AFTER\s*/, '')}`.trim());
export const roundShort = (r: Round) => roundWord(r.label);

/* ---------- 写真 ---------- */
let sample: { before: Shot[]; after: Shot[] } | null = null;
/**
 * 見本に使う患者のカルテ番号は、院の Dropbox の _Aligne/見本.json（{"karte":"番号"}）から読む。
 * このコードは公開されているので、番号は書かない。ファイルがなければ、描いた顔の見本のまま
 */
const sampleKarte = async () => {
  const v = (await dbx.readAligneJson('見本.json')) as { karte?: unknown } | null;
  return typeof v?.karte === 'string' || typeof v?.karte === 'number' ? String(v.karte).trim() : '';
};
let real: { before: Shot[]; after: Shot[]; label: string } | null = null;
let realLoading = false;
/** 見本の術後の表記（AFTER 6M など） */
export const sampleLabel = () => (sampleReady() ? real!.label : 'AFTER 1M');
/** 見本の写真がそろっているか（ログインしていなければ使わない） */
export const sampleReady = () => !!real && dbx.isLoggedIn();
/** 見本の患者の写真を読む（術前と、いちばん新しい術後）。そろったら onReady */
export async function loadSample(onReady: () => void) {
  if (real || realLoading || !dbx.isLoggedIn()) return;
  realLoading = true;
  try {
    // どの院を選んでいても同じ見本が出るように、院の症例写真フォルダに限らず探す
    const karte = await sampleKarte();
    if (!karte) return;
    const p = await dbx.findPatientAnywhere(karte);
    if (!p) return;
    const ss = await dbx.sessions(p);
    const b = ss.find(dbx.isBefore);
    // 術後は、名前で時期が分かる回を新しい順に試す（作成済みの画像などのフォルダは使わない）
    const afters = ss.filter((s) => !dbx.isBefore(s) && !/作成|created|動画|movie/i.test(s.name));
    const known = afters.filter((s) => host.roundLabel(s.name, false) !== s.name);
    const cands = [...known.reverse(), ...afters.filter((s) => !known.includes(s)).reverse()];
    console.info('見本:', { 回: ss.map((s) => `${s.name}(${s.files.length})`), 術前: b?.name ?? null, 候補: cands.map((s) => s.name) });
    if (!b || !cands.length) return;
    /**
     * 1 回分の写真を少しずつ読む。done(r) が true になった時点で止め、続きは more() で読む。
     * 見本は小さく表示するだけなので、縮小版も小さめ（長辺 1024px）で取る
     */
    const reader = (s: dbx.Session, isBefore: boolean) => {
      const r: Round = { name: s.name, label: host.roundLabel(s.name, isBefore), isBefore, shots: [] };
      let i = 0;
      const keep = () => {
        // 向きごとに 1 枚だけ残す（iPad のメモリを使いすぎないように）
        const seen = new Set<string>();
        r.shots = r.shots.filter((x) => !x.skip && !seen.has(x.angle) && (seen.add(x.angle), true));
      };
      const more = async (done: (r: Round) => boolean) => {
        while (i < s.files.length && !done(r)) {
          const chunk = s.files.slice(i, i + 3);
          i += chunk.length;
          const files = (await dbx.thumbnails(chunk.map((e) => e.path), undefined, 'w1024h768')).filter((f): f is File => !!f);
          await host.analyze(r, files, [], () => {});
          keep();
        }
        return r;
      };
      return { r, more, left: () => i < s.files.length };
    };
    const hasFront = (r: Round) => r.shots.some((x) => x.angle === 'front');
    // まず正面だけ（術前 → 術後）。そろったらすぐ見本を出す
    const rb = reader(b, true);
    await rb.more(hasFront);
    console.info('見本: 術前の使える写真', rb.r.shots.length);
    if (!rb.r.shots.length) return;
    let ra: ReturnType<typeof reader> | null = null;
    for (const a of cands.slice(0, 3)) {
      const x = reader(a, false);
      await x.more(hasFront);
      console.info('見本: 術後の使える写真', a.name, x.r.shots.length);
      if (x.r.shots.length) {
        ra = x;
        break;
      }
    }
    if (!ra) return;
    const show = () => {
      real = { before: [...rb.r.shots], after: [...ra!.r.shots], label: ra!.r.label };
      onReady();
    };
    show();
    // 残りの向きは裏で読み、術前にある向きが術後にもそろったら描き直す
    const all = (r: Round) => r.shots.length >= 6;
    await rb.more(all);
    const want = new Set(rb.r.shots.map((x) => x.angle));
    await ra.more((r) => [...want].every((g) => r.shots.some((x) => x.angle === g)));
    console.info('見本: 全部の向き', rb.r.shots.length, ra.r.shots.length);
    if (rb.r.shots.length !== real!.before.length || ra.r.shots.length !== real!.after.length) show();
  } catch (e) {
    console.error('見本の写真を読めませんでした', e);
  } finally {
    realLoading = false;
  }
}
/** 患者を選んでいないときの見本（見本の患者の写真。読めないときだけ仮の顔） */
const samples = () =>
  sampleReady()
    ? real!
    : (sample ??= { before: fakeRound('sample-b', { skin: [178, 134, 112], nose: 0.2, seed: 11 }), after: fakeRound('sample-a', { skin: [222, 178, 154], nose: 0, seed: 29 }) });
export function shotOf(id: string | null): Shot | undefined {
  if (!id) return undefined;
  for (const r of S.rounds) {
    const s = r.shots.find((x) => x.id === id);
    if (s) return s;
  }
  const sm = samples();
  return [...sm.before, ...sm.after].find((s) => s.id === id);
}
export const ctx: RenderCtx = {
  photo: (id) => {
    const s = shotOf(id);
    return s && { photo: s.photo, full: s.full, analysis: s.a, angle: s.angle };
  },
  image: () => undefined,
  logo: () => undefined,
};
export const befores = () => S.rounds.filter((r) => r.isBefore).flatMap((r) => r.shots);
export const afterRounds = () => S.rounds.map((r, i) => ({ r, i })).filter((x) => !x.r.isBefore && x.r.shots.length);
export const hasPhotos = () => S.rounds.some((r) => r.shots.length);
const shotsNow = (after: number) => (hasPhotos() ? { before: befores(), after: S.rounds[after]?.shots ?? [] } : samples());

/* ---------- 型から作る ---------- */
const DEF_LABEL: NonNullable<CaseType['label']> = { style: 'corner', pos: 'bl', size: 3.7, color: '#ffffff' };
const fill = (o: Opts): FillOptions => ({
  clinicId: entry.clinicId || undefined,
  afterLabel: o.afterLabel,
  angles: o.angles,
  part: o.part,
  patientPath: S.patient?.path,
});
/** 型の絵・作品を作る。写真がないときは仮の顔 */
export const make = (t: CaseType, o: Opts = { after: S.o.after, afterLabel: S.o.afterLabel }): Doc => docFromType(t, shotsNow(o.after), fill(o));
/** いつも仮の顔で作る（TOP の絵） */
export const sampleDoc = (t: CaseType): Doc => docFromType(t, samples(), { clinicId: entry.clinicId || undefined, afterLabel: sampleReady() ? real!.label : 'AFTER 1M' });
/** この型・この院のラベル（型がラベルなしなら、左下の文字だけ） */
export function labelFor(role: PhotoLayer['role']): PhotoLabel | null {
  const t = S.type!;
  const d = make({ ...t, label: t.label ?? DEF_LABEL }, S.o);
  const l = d.pages.flatMap(photosOf).find((x) => x.role === role)?.label;
  return l ? { ...l, text: textFor(role) } : null;
}

export const photosOf = (p: Page): PhotoLayer[] => p.layers.filter((l): l is PhotoLayer => l.kind === 'photo');
export const allPhotos = (d: Doc): PhotoLayer[] => d.pages.flatMap(photosOf);
/** 1 組＝前後 1 ペア。別々のファイルの型は 2 ページで 1 組 */
export function unitsOf(d: Doc): Page[][] {
  const m = new Map<string, Page[]>();
  for (const p of d.pages) {
    const k = photosOf(p)[0]?.pairId ?? p.id;
    m.set(k, [...(m.get(k) ?? []), p]);
  }
  return [...m.values()];
}
export const lacks = (u: Page[]) => u.flatMap(photosOf).filter((l) => !l.shotId);
const lackOff = (d: Doc) => new Set(unitsOf(d).filter((u) => lacks(u).length).map((u) => u[0].id));

/**
 * 型を選んで、写真を入れた作品を作る。
 * 同じ患者で型を変えたときは、目元ぼかしのオンと手で直した位置を引き継ぐ（隠したはずの目元が、知らないうちに出ないように）
 */
export function start(t: CaseType) {
  const old = S.doc ? allPhotos(S.doc) : [];
  S.type = t;
  S.o = { after: S.o.after, afterLabel: S.o.afterLabel, word: S.o.word, wordB: S.o.wordB };
  S.sel = null;
  S.hist = [];
  S.hi = -1;
  const [d, off] = build(t);
  commit(keepHidden(d, old), off);
  asMade = JSON.stringify(typeNow());
}
/** 続きから開いたとき、まだ読めていなかった写真（枠の id → 使っていた写真とぼかし） */
let lost = new Map<string, { ref: ShotRef; blurs: PhotoLayer['blurs']; shot: string }>();
/** あとから読めた写真を、空いている枠にだけ入れる。前後がそろった向きが増えたら、チェックなしで足す */
export function fillIn() {
  const old = S.doc!, pair = recipeOf(S.type!).combo === 'pair';
  const [fresh] = build(S.type!);
  const news = allPhotos(fresh), was = allPhotos(old), off = new Set(S.off);
  const used = new Set(was.map((l) => l.shotId));
  const same = (a: PhotoLayer, b: PhotoLayer) => a.angleHint === b.angleHint && a.role === b.role;
  let d = old;
  for (const [i, l] of was.entries()) {
    if (l.shotId) continue;
    const m = lost.get(l.id);
    const back = m && S.rounds[m.ref.round]?.shots.find((s) => s.name === m.ref.name)?.id;
    const at = pair ? news.find((x) => same(x, l)) : news[i] && same(news[i], l) ? news[i] : undefined;
    const id = back ?? (at?.shotId && (l.part || !used.has(at.shotId)) ? at.shotId : null);
    if (!id) continue;
    used.add(id);
    d = updateLayers(d, l.id, {
      shotId: id,
      ...(back && m.blurs?.shot === m.shot ? { blurs: { ...m.blurs, shot: id } } : {}),
      ...(l.label ? { label: { ...l.label, text: textOf({ ...l, shotId: id }) } } : {}),
    });
  }
  for (const u of unitsOf(d)) {
    const before = u.flatMap(photosOf).some((l) => !was.find((x) => x.id === l.id)!.shotId);
    if (before && !lacks(u).length) off.delete(u[0].id);
  }
  if (pair) {
    const have = new Set(was.map((l) => l.angleHint));
    for (const u of unitsOf(fresh)) {
      if (lacks(u).length || have.has(photosOf(u[0])[0].angleHint)) continue;
      off.add(u[0].id);
      d = { ...d, pages: [...d.pages, ...u] };
      for (const l of u.flatMap(photosOf)) {
        const f = was.find((x) => x.role === l.role) ?? was[0];
        d = updateLayers(d, l.id, { part: f.part, blurEyes: f.blurEyes, blackBg: f.blackBg, clear: f.clear, colorMatch: f.colorMatch, label: f.label && { ...f.label, text: textOf(l) } });
      }
    }
  }
  if (d !== old) commit(d, off);
}
/** 開いたときのままか（テンプレから変えていないか） */
let asMade = '';
export const untouched = () => JSON.stringify(typeNow()) === asMade;
/** 前後ペアは、テンプレの向きのほかに、写真がそろっている向きも並べる（チェックを付けた向きだけ書き出す） */
function build(t: CaseType): [Doc, Set<string>] {
  let use: Angle[] = [];
  if (recipeOf(t).combo === 'pair' && !t.slots.some((s) => s.angleHint)) {
    const now = shotsNow(S.o.after);
    use = anglesFor(t, now, S.o);
    const has = (l: Shot[], a: Angle) => l.some((s) => !s.skip && s.angle === a);
    S.o.angles = [...use, ...ANGLES.filter((a) => !use.includes(a) && has(now.before, a) && has(now.after, a))];
  }
  let d = make(t, S.o);
  if (recipeOf(t).combo === 'free') {
    // 自由：術後の枠には、術後の回を古い順に 1 枚ずつ。最後の枠が、いちばん新しい回になるように
    const rs = afterRounds();
    const to = allPhotos(d).filter((x) => x.role === 'after');
    for (const [k, l] of to.entries()) {
      const s = rs[Math.min(k + Math.max(0, rs.length - to.length), rs.length - 1)]?.r.shots.find((x) => !x.skip && x.angle === l.angleHint);
      if (s && l.shotId !== s.id) d = updateLayers(d, l.id, { shotId: s.id });
    }
  }
  if (recipeOf(t).combo !== 'pair') {
    // 同じ写真が 2 つの枠に入ったら、同じ回・同じ向きの別の写真にする（なければそのまま）
    const used = new Set<string>();
    for (const l of allPhotos(d)) {
      if (!l.shotId) continue;
      const same = l.part ? null : used.has(l.shotId) && S.rounds.find((r) => r.shots.some((x) => x.id === l.shotId));
      const s = same && same.shots.find((x) => !x.skip && x.angle === l.angleHint && !used.has(x.id));
      if (s) d = updateLayers(d, l.id, { shotId: s.id });
      used.add(s ? s.id : l.shotId);
    }
  }
  for (const l of allPhotos(d)) if (l.label) d = updateLayers(d, l.id, { label: { ...l.label, text: textOf(l) } });
  const off = lackOff(d);
  if (use.length) for (const u of unitsOf(d)) if (!use.includes(photosOf(u[0])[0].angleHint!)) off.add(u[0].id);
  return [d, off];
}
/** 目元ぼかしのオンと手で直した位置を引き継ぐ */
function keepHidden(d: Doc, old: PhotoLayer[]): Doc {
  const hide = old.some((l) => l.blurEyes);
  for (const l of allPhotos(d)) {
    const blurs = old.find((x) => x.blurs && x.blurs.shot === l.shotId)?.blurs;
    if (hide || blurs) d = updateLayers(d, l.id, { blurEyes: hide || l.blurEyes, ...(blurs && { blurs }) });
  }
  return d;
}
/** 画面で形を変えた型の id。院のテンプレには入らない */
export const NOW = 'now';
/** 今の作品の写真欄の役目（向き・寄りは、画面で変えたものにする） */
const cellsNow = () => {
  const t = S.type!, ls = allPhotos(S.doc!), pair = recipeOf(t).combo === 'pair';
  return t.slots.map(({ x: _x, y: _y, w: _w, h: _h, ...c }, i) => ({ ...c, part: ls[i]?.part ?? null, ...(pair ? {} : { angleHint: ls[i]?.angleHint ?? c.angleHint }) }));
};
/** 書き出す向き（前後ペアのとき） */
const usedAngles = () => {
  const us = unitsOf(S.doc!), on = us.filter((u) => !S.off.has(u[0].id));
  return [...new Set((on.length ? on : us).map((u) => photosOf(u[0])[0].angleHint ?? 'front'))];
};
/** 今の画面のとおりの型（テンプレに残す・次に開いたときの初めの形） */
export function typeNow(): CaseType {
  const t = S.type!, l = allPhotos(S.doc!);
  const { text: _, ...label } = l.find((x) => x.label)?.label ?? { text: '' };
  return {
    // 枠に入れた写真に合わせて、術前・術後の並びも残す
    ...layOut(t, cellsNow().map((c, i) => (recipeOf(t).combo === 'pair' ? c : { ...c, role: l[i].role })), recipeOf(t)), id: NOW, builtin: false, hidden: undefined, note: undefined,
    angles: recipeOf(t).combo === 'pair' ? usedAngles() : t.angles,
    label: 'style' in label ? (label as CaseType['label']) : null,
    blurEyes: l.every((x) => x.blurEyes), blackBg: l[0].blackBg, clear: !!l[0].clear,
  };
}
/** 組み合わせ・並べ方・すき間・大きさを変える。組み合わせが同じなら、選んだ写真と調整はそのまま */
export function relay(p: Partial<Recipe>) {
  const now = recipeOf(S.type!), old = allPhotos(S.doc!);
  const r = { ...now, ...p };
  r.n = r.combo === 'free' ? (FREE_N.includes(r.n) ? r.n : 3) : r.combo === 'two' ? 4 : 2;
  // 小さい写真欄に 1 枚ずつ入れる型を 1 枚にまとめるときは、荒くならない大きさにする
  if (now.lay === 'split' && r.lay !== 'split' && r.w < 1080 && !p.w) [r.w, r.h] = [1080, Math.round((r.h * 1080) / r.w)];
  const same = r.combo === now.combo && r.n === now.n;
  const at = old.findIndex((l) => l.id === S.sel);
  const base = typeNow();
  if (same) {
    const oldOff = unitsOf(S.doc!).flatMap((u, i) => (S.off.has(u[0].id) ? [i] : []));
    S.type = { ...layOut(base, cellsNow(), r), label: base.label };
    S.type.name = nameOf(S.type);
    let d = make(S.type, S.o);
    for (const [i, l] of allPhotos(d).entries()) {
      const { id: _i, x: _x, y: _y, w: _w, h: _h, pairId: _p, ...keep } = old[i];
      d = updateLayers(d, l.id, keep);
    }
    S.sel = at >= 0 ? allPhotos(d)[at].id : null;
    // 1 枚ずつの「術前2」などは、まとめると組の数が変わる
    const us = unitsOf(d);
    return commit(d, us.length === unitsOf(S.doc!).length ? oldOff.map((i) => us[i][0].id) : lackOff(d));
  }
  const a0 = old[at]?.angleHint ?? usedAngles()[0];
  const pool = r.combo === 'before2' ? befores() : S.rounds[S.o.after]?.shots ?? [];
  const a1 = usedAngles().find((a) => a !== a0) ?? (['profileL', 'profileR', 'obliqueL', 'obliqueR', 'front', 'aori'] as Angle[]).find((a) => a !== a0 && pool.some((s) => !s.skip && s.angle === a)) ?? a0;
  S.type = layOut({ ...base, angles: [a0] }, cellsFor(r.combo, r.n, a0, a1, (old[at] ?? old[0]).part), r);
  S.type.name = nameOf(S.type);
  S.o = { ...S.o, angles: undefined, part: undefined };
  const [d, off] = build(S.type);
  S.sel = r.combo === 'pair' ? null : allPhotos(d)[0].id;
  commit(keepHidden(d, old), off);
}
/** 枠に写真を入れる。どの枠にも、術前・術後のどちらも入る（役目と時期ラベルは写真に合わせる） */
export function assign(id: string, shotId: string) {
  const l = allPhotos(S.doc!).find((x) => x.id === id)!;
  if (l.shotId === shotId) return;
  const round = S.rounds.find((r) => r.shots.some((s) => s.id === shotId));
  let d = swapShot(S.doc!, id, shotId);
  const role = round ? (round.isBefore ? 'before' : 'after') : l.role;
  const next = { ...l, shotId, role };
  const pair = recipeOf(S.type!).combo === 'pair';
  d = updateLayers(d, id, { role, ...(pair ? {} : { angleHint: shotOf(shotId)?.angle ?? l.angleHint }), label: l.label && { ...l.label, text: textOf(next) } });
  const off = new Set(S.off);
  const u = unitsOf(d).find((x) => x.some((p) => photosOf(p).some((y) => y.id === id)))!;
  // 足りなかった写真が入ったら、書き出す組に戻す
  if (!l.shotId && !lacks(u).length) off.delete(u[0].id);
  commit(d, off);
}
/** 写真に入れる時期ラベル。入っている写真の回に合わせる */
export function textOf(l: Pick<PhotoLayer, 'role' | 'shotId'>): string {
  const i = S.rounds.findIndex((r) => r.shots.some((s) => s.id === l.shotId));
  const r = S.rounds[i];
  if (!r || r.isBefore || i === S.o.after) return textFor(r ? (r.isBefore ? 'before' : 'after') : l.role);
  return labelTextFor('after', { clinicId: entry.clinicId, afterLabel: r.label });
}

/**
 * 向き・寄る部位・術後の回を変えて組み直す。目元ぼかし・背景・ラベルの設定は引き継ぐ。
 * 同じ向きの術前は、選んだ写真と調整をそのまま残す（術後の回だけを変えたとき）。
 */
export function rebuild(p: Partial<Opts>) {
  const old = allPhotos(S.doc!);
  const oldOff = unitsOf(S.doc!).filter((u) => S.off.has(u[0].id) && !lacks(u).length).map((u) => photosOf(u[0])[0].angleHint);
  const o = { ...S.o, ...p };
  let d = make(S.type!, o);
  const keep = p.part === undefined && !p.angles;
  const first = (r: PhotoLayer['role']) => old.find((l) => l.role === r) ?? old[0];
  const now = allPhotos(d);
  for (const [i, l] of now.entries()) {
    const f = old.length === now.length && old[i].role === l.role ? old[i] : first(l.role), same = keep && l.role === 'before' ? old[i] : undefined;
    d = updateLayers(d, l.id, {
      part: f.part,
      blurEyes: f.blurEyes,
      blackBg: f.blackBg,
      clear: f.clear,
      colorMatch: f.colorMatch,
      label: f.label && { ...f.label, text: textFor(l.role, o) },
      ...(same && same.angleHint === l.angleHint && same.shotId ? { shotId: same.shotId, adjust: same.adjust, blurs: same.blurs } : {}),
    });
  }
  S.o = o;
  const off = lackOff(d);
  if (keep) for (const u of unitsOf(d)) if (oldOff.includes(photosOf(u[0])[0].angleHint)) off.add(u[0].id);
  // 選んでいた写真は、組み直すと id が変わる。同じ位置のものを選び直す
  const at = old.findIndex((l) => l.id === S.sel);
  S.sel = at >= 0 ? (allPhotos(d)[at]?.id ?? null) : null;
  commit(d, off);
}
export const textFor = (role: PhotoLayer['role'], o: Opts = S.o) =>
  (role === 'before' ? o.wordB : o.word) || labelTextFor(role === 'before' ? 'before' : 'after', { clinicId: entry.clinicId, afterLabel: o.afterLabel });

/* ---------- 取り消し・やり直し ---------- */
const MAX_HIST = 100;
export function commit(doc: Doc, off: Iterable<string> = S.off) {
  S.doc = doc;
  S.off = new Set(off);
  S.hist = [...S.hist.slice(0, S.hi + 1), { doc, off: [...S.off], o: { ...S.o }, type: S.type! }].slice(-MAX_HIST);
  S.hi = S.hist.length - 1;
  changed();
}
export const canUndo = () => S.hi > 0;
export const canRedo = () => S.hi < S.hist.length - 1;
export function step(n: 1 | -1) {
  const s = S.hist[S.hi + n];
  if (!s) return false;
  S.hi += n;
  S.doc = s.doc;
  S.off = new Set(s.off);
  S.o = { ...s.o };
  S.type = s.type;
  if (S.sel && !allPhotos(s.doc).some((l) => l.id === S.sel)) S.sel = null;
  changed();
  return true;
}
let onChange = () => {};
export const whenChanged = (f: () => void) => (onChange = f);
const changed = () => onChange();

/* ---------- 読み込み ---------- */
export function reset(patient: dbx.Patient | null, rounds: Round[], sessions: string[] = []) {
  if (S.load) S.load.stop = true;
  drop();
  clearRenderCache();
  Object.assign(S, { patient, rounds, sessions, type: null, doc: null, off: new Set(), sel: null, hist: [], hi: -1, load: null });
  pickAfter();
}
/** 術後はいちばん新しい回から */
function pickAfter() {
  const last = S.rounds.map((r, i) => ({ r, i })).filter((x) => !x.r.isBefore).pop();
  S.o = { after: last?.i ?? -1, afterLabel: last?.r.label ?? 'AFTER' };
}

/** 選んだ撮影回を Dropbox から読む。写真が入るたびに onStep、終わったら true（取り消したら false） */
export async function loadSessions(p: dbx.Patient, sel: dbx.Session[], onStep: () => void): Promise<boolean> {
  host.release();
  reset(
    p,
    sel.map((s) => {
      const b = dbx.isBefore(s);
      return { name: b ? 'Before' : s.name, label: host.roundLabel(s.name, b), isBefore: b, shots: [] };
    }),
    sel.map((s) => s.name),
  );
  return read(sel.flatMap((s, round) => s.files.map((e) => ({ round, entry: e }))), onStep);
}
/** 読み込めなかった写真だけ、もう一度 */
export const retry = (onStep: () => void) => read(S.load?.failed ?? [], onStep);

async function read(jobs: Load['failed'], onStep: () => void): Promise<boolean> {
  const me: Load = { done: 0, all: jobs.length, failed: [], error: '', stop: false };
  S.load = me;
  const CHUNK = 12;
  // 同じ回の写真をまとめて取る（届いた分から向きを判定し、その間に次のまとまりを取る）
  const parts: Load['failed'][] = [];
  for (const j of jobs) {
    const p = parts[parts.length - 1];
    if (p && p.length < CHUNK && p[0].round === j.round) p.push(j);
    else parts.push([j]);
  }
  /** 縮小版を取る。縮小版がない写真は元の写真を取る。取れなかった写真は null、まとめて取れなかったら Error */
  const fetchPart = async (part: Load['failed']): Promise<(File | null)[] | Error> => {
    try {
      const out: (File | null)[] = [];
      for (const [k, f] of (await dbx.thumbnails(part.map((j) => j.entry.path))).entries()) {
        if (me.stop) break;
        out.push(
          f ??
            (await dbx.download(part[k].entry.path).catch((err) => {
              console.error(err);
              return null;
            })),
        );
      }
      return out;
    } catch (err) {
      console.error(err);
      return err instanceof Error ? err : new Error(String(err));
    }
  };
  await inTurn(parts, fetchPart, async (files, part) => {
    if (me.stop) return false;
    const round = part[0].round;
    const got: { file: File; entry: dbx.Entry }[] = [];
    if (files instanceof Error) {
      me.error = files.message;
      me.failed.push(...part);
      me.done += part.length;
      onStep();
      return;
    }
    for (const [k, file] of files.entries()) {
      if (file) got.push({ file, entry: part[k].entry });
      else {
        me.failed.push(part[k]);
        me.done++;
      }
    }
    const r = S.rounds[round];
    await host.analyze(r, got.map((g) => g.file), got.map((g) => (signal?: AbortSignal) => dbx.download(g.entry.path, signal)), () => {
      me.done++;
      if (!me.stop) onStep();
    });
    if (me.stop) return false;
    const in_ = new Set(r.shots.map((s) => s.name));
    for (const g of got) if (!in_.has(g.file.name)) me.failed.push({ round, entry: g.entry });
  });
  if (me.stop) return false;
  me.done = me.all;
  if (!me.failed.length) S.load = null;
  onStep();
  return true;
}
export const loading = () => !!S.load && S.load.done < S.load.all;

/* ---------- 型の保存先（Dropbox の 症例写真/_Aligne/型.json。ログインしていなければこの端末） ---------- */
export const store = new TypeStore(localTypeAdapter);
const dropbox = dropboxTypeAdapter({ read: dbx.readAligneJson, write: dbx.writeAligneJson });
let where: 'local' | 'dropbox' | '' = '';
export const typesIn = () => (dbx.isLoggedIn() ? 'Dropbox の _Aligne / 型.json に保存し、同じ Dropbox を使う Mac・iPad に出ます' : 'この端末に保存します。Dropbox にログインすると、ほかの Mac・iPad にも出ます');
/** 型を読み直す。初めて Dropbox につないだときは、この端末で作っていた型を足す */
export async function loadTypes(): Promise<void> {
  const to = dbx.isLoggedIn() ? 'dropbox' : 'local';
  if (to === where) return void (await store.load());
  if (to === 'local') {
    await store.use(localTypeAdapter);
    where = to;
    return;
  }
  const mine = await localTypeAdapter.read();
  if (mine?.types?.length) {
    try {
      if (where !== 'local') await store.use(localTypeAdapter);
      await store.use(dropbox, { merge: true });
      await localTypeAdapter.write({ ...mine, types: [], hiddenBuiltins: [], order: {} });
      where = to;
      return;
    } catch (e) {
      // 書けないときは、この端末の型を残したまま、読むだけにする
      console.error(e);
      toast(`この端末で作った型を Dropbox に足せませんでした。${String((e as Error).message ?? e)}`, { error: true, ms: 5000 });
    }
  }
  await store.use(dropbox);
  where = to;
}

/* ---------- 続きの記録（この端末だけ。写真は残さず、どの写真を使ったかだけ） ---------- */
export interface ShotRef { round: number; name: string }
/** 作品が使っている写真を、撮影回の番号とファイル名で残す */
export function refsOf(doc: Doc, rounds = S.rounds): Record<string, ShotRef> {
  const out: Record<string, ShotRef> = {};
  for (const l of allPhotos(doc)) {
    if (!l.shotId || out[l.shotId]) continue;
    const round = rounds.findIndex((r) => r.shots.some((s) => s.id === l.shotId));
    if (round >= 0) out[l.shotId] = { round, name: rounds[round].shots.find((s) => s.id === l.shotId)!.name };
  }
  return out;
}
/** 読み直した写真に当てはめる。見つからない写真の欄は空にして、その数を返す */
export function relink(doc: Doc, refs: Record<string, ShotRef>): { doc: Doc; miss: number } {
  let miss = 0;
  const now = (id: string) => {
    const r = refs[id];
    return r && S.rounds[r.round]?.shots.find((s) => s.name === r.name)?.id;
  };
  let d = doc;
  for (const l of allPhotos(doc)) {
    if (!l.shotId) continue;
    const id = now(l.shotId) ?? null;
    if (!id) miss++;
    d = updateLayers(d, l.id, { shotId: id, blurs: id && l.blurs?.shot === l.shotId ? { ...l.blurs, shot: id } : undefined });
  }
  return { doc: d, miss };
}

const WKEY = 'aligne-assistant-work-v1';
export interface Work {
  v: 1;
  path: string;
  at: string;
  sessions: string[];
  clinicId: string;
  type: CaseType;
  doc: Doc;
  shots: Record<string, ShotRef>;
  off: string[];
  o: Opts;
}
const works = (): Record<string, Work> => {
  try {
    const o = JSON.parse(localStorage.getItem(WKEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
};
export const loadWork = (path: string): Work | null => {
  const w = works()[path];
  return w?.v === 1 && w.doc && w.type ? w : null;
};
export function dropWork(path: string) {
  const o = works();
  delete o[path];
  put(o);
}
let told = false;
/** 残せたら true。残せなくても作業は続けられるので、知らせるのは最初の 1 回だけ */
const put = (o: Record<string, Work>): boolean => {
  try {
    localStorage.setItem(WKEY, JSON.stringify(o));
    told = false;
    return true;
  } catch (e) {
    console.error(e);
    if (!told && document.visibilityState === 'visible') {
      told = true;
      toast('途中の作業を、この端末に残せませんでした（端末の空きが足りないかもしれません）。画面を閉じる前に書き出してください', { error: true, ms: 8000 });
    }
    return false;
  }
};
/** 途中の作業を残す。残せなかったときだけ false */
export function saveWork(): boolean {
  const { patient, doc, type } = S;
  if (!patient || !S.sessions.length || !doc || !type || loading()) return true;
  const keep = new Set(host.recent().map((r) => r.p.path));
  const o = Object.fromEntries(Object.entries(works()).filter(([p]) => keep.has(p)));
  o[patient.path] = { v: 1, path: patient.path, at: new Date().toISOString(), sessions: S.sessions, clinicId: entry.clinicId, type, doc, shots: refsOf(doc), off: [...S.off], o: S.o };
  return put(o);
}
/** 続きから：読み直した写真を当てはめる */
export function applyWork(w: Work): number {
  const { doc, miss } = relink(w.doc, w.shots);
  const now = new Map(allPhotos(doc).map((l) => [l.id, l.shotId]));
  lost = new Map(allPhotos(w.doc).flatMap((l) => (l.shotId && !now.get(l.id) && w.shots[l.shotId] ? [[l.id, { ref: w.shots[l.shotId], blurs: l.blurs, shot: l.shotId }] as const] : [])));
  S.type = store.find(w.type.id) ?? w.type;
  S.o = S.rounds[w.o.after] ? w.o : { ...w.o, after: S.o.after };
  S.hist = [];
  S.hi = -1;
  S.sel = null;
  commit(doc, [...w.off, ...lackOff(doc)]);
  return miss;
}
