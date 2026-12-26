/**
 * 守屋先生モードの途中保存と、作った投稿の直し。
 * ・途中保存：文字・配置・ChatGPT の返事と「どの写真を使ったか」だけを、この端末に残す。写真そのものは残さず、続きを開くときに Dropbox から読み直す
 * ・直し：書き出した画像を Dropbox に保存したとき、同じフォルダに編集データ.json を足す。ほかの端末でも、それを開けば続きから直せる
 */
import { normalizeDoc } from '../doc/model';
import type { Doc } from '../doc/types';
import * as dbx from '../dropbox';
import { idb, POST_WORK_KEY } from '../manual/image-store';
import { toast } from '../ui/motion';
import type { Talk } from './propose';
import { host, refsOf, relink, S, type ShotRef } from './state';

export interface PostWork {
  v: 1;
  path: string;
  at: string;
  sessions: string[];
  doc: Doc;
  shots: Record<string, ShotRef>;
  talk: Talk | null;
}
const ok = (w: PostWork | undefined): w is PostWork => w?.v === 1 && !!w.doc && Array.isArray(w.sessions) && !!w.shots;
const all = (): Record<string, PostWork> => {
  try {
    const o = JSON.parse(localStorage.getItem(POST_WORK_KEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
};
/** 患者を選ばずに開いたひな形は、path が空 */
export const loadPost = (path: string): PostWork | null => {
  const w = all()[path];
  return ok(w) ? w : null;
};
export function dropPost(path: string) {
  const o = all();
  delete o[path];
  try {
    localStorage.setItem(POST_WORK_KEY, JSON.stringify(o));
  } catch {
    /* 消せなくても、次の保存で置き換わる */
  }
}

/** いま開いている投稿 */
let now: { doc: Doc; talk: () => Talk | null; saved: boolean; told: boolean } | null = null;
const record = (doc: Doc, talk: Talk | null): PostWork => ({ v: 1, path: S.patient?.path ?? '', at: new Date().toISOString(), sessions: S.sessions, doc, shots: refsOf(doc), talk });

/** 編集を始める。何も直さないうちは保存しない（前の途中保存を、開いただけで置き換えないように） */
export function beginPost(doc: Doc, talk: () => Talk | null) {
  now = { doc, talk, saved: true, told: false };
}
export function endPost() {
  now = null;
}
/** 直すたびに残す。残せなかったときは、1 回だけ知らせる */
export function savePost(doc?: Doc) {
  if (!now || (doc && doc === now.doc)) return;
  if (doc) now.doc = doc;
  const path = S.patient?.path ?? '';
  const keep = new Set(['', path, ...host.recent().map((r) => r.p.path)]);
  const o = Object.fromEntries(Object.entries(all()).filter(([p]) => keep.has(p)));
  o[path] = record(now.doc, now.talk());
  try {
    localStorage.setItem(POST_WORK_KEY, JSON.stringify(o));
    now.saved = true;
  } catch (e) {
    console.error(e);
    now.saved = false;
    if (!now.told) toast('途中の作業を端末に残せません。アプリを閉じる前に書き出してください', { error: true, ms: 6000 });
    now.told = true;
  }
}
/** 今の作業が端末に残っているか */
export const postSaved = () => !!now?.saved;

/** 読み直した写真を当てはめて、開ける形にする */
export function openWork(w: Pick<PostWork, 'doc' | 'shots'> & { talk?: Talk | null }): { doc: Doc; miss: number; talk: Talk | null } {
  const { doc, miss } = relink(normalizeDoc(w.doc), w.shots);
  return { doc, miss, talk: w.talk ?? null };
}

/* ---------- 作った投稿の編集データ（Dropbox の、その投稿の画像と同じフォルダ） ---------- */
const DATA = '編集データ';
const isData = (n: string) => n.normalize('NFC').startsWith(DATA) && /\.json$/i.test(n);
const order = (n: string) => Number(n.match(/\((\d+)\)/)?.[1] ?? 0);
export interface Made extends PostWork { images: Record<string, string> }

/** 書き出した投稿の編集データ。足した画像（使い回しのページ・宣材など）も入れ、ほかの端末でも同じに開けるようにする */
export function madeFile(doc: Doc, images: Record<string, string>): File {
  const x: Made = { ...record(doc, now?.talk() ?? null), images };
  return new File([JSON.stringify(x)], `${DATA}.json`, { type: 'application/json' });
}
/** その投稿の編集データの場所（なければ null）。同じ日に 2 回書き出したときは新しいほう */
export async function findMade(folder: string): Promise<string | null> {
  const a = (await dbx.listFolder(folder)).filter((e) => e.tag === 'file' && isData(e.name)).sort((x, y) => order(y.name) - order(x.name));
  return a[0]?.path ?? null;
}
export async function readMade(path: string): Promise<Made> {
  const x = JSON.parse(await (await dbx.download(path)).text()) as Made;
  if (!ok(x)) throw new Error('編集データの中身が壊れていて読めません');
  const images: Record<string, string> = {};
  for (const [k, v] of Object.entries(x.images ?? {})) if (k.startsWith('mimg:') && typeof v === 'string' && /^data:image\/(png|jpeg);base64,/.test(v)) images[k] = v;
  return { ...x, images };
}
/** この端末に置いてよい画像（使い回しのページ・宣材）だけ、端末にも入れる。ほかの画像は開いている間だけ */
export async function keepShared(images: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(images)) if (/^mimg:(post|senzai)-/.test(k)) await idb('readwrite', (s) => s.put(v, k));
}
