/**
 * 書き出しに使う元サイズの写真を、調整・仕上げの画面にいる間に裏で取っておく。
 * 持つのは圧縮されたままのファイルだけで、メモリの中だけに置く（端末には保存しない）。展開した画像（s.full）は、今までどおり書き出しの間だけ。
 */
import type { Shot } from './classify';

/** 持つ枚数・合計の大きさ・同時に取る枚数の上限（iPad のメモリを使いすぎないように） */
export const LIMIT = { files: 24, bytes: 150e6, parallel: 3 };
/** 写真を続けて入れ替えている間は取りに行かない（ミリ秒） */
const SETTLE = 300;

/** Shot.fetchFull。途中でやめる合図を渡せる（使わない関数に渡しても害はない） */
type Get = (signal?: AbortSignal) => Promise<File>;
interface Item {
  get: Get;
  state: 'wait' | 'run' | 'done' | 'fail';
  /** 今の作品で使う */
  wanted: boolean;
  /** 書き出しが待っている・使っている数 */
  users: number;
  file?: File;
  stop: AbortController;
  promise: Promise<File>;
  ok(f: File): void;
  ng(e: unknown): void;
}
/** fetchFull は写真 1 枚に 1 つなので、それを名札にする */
const items = new Map<Get, Item>();
let running = 0;
let timer = 0;
const bytes = (but?: Item) => [...items.values()].reduce((v, x) => v + (x !== but && x.file ? x.file.size : 0), 0);
/** いま持っているもの（確認用） */
export const held = () => ({ files: [...items.values()].filter((x) => x.file).length, bytes: bytes(), running, wanted: [...items.values()].filter((x) => x.wanted).length });

function add(get: Get, from?: Item): Item {
  let ok!: Item['ok'], ng!: Item['ng'];
  const promise = new Promise<File>((a, b) => ((ok = a), (ng = b)));
  promise.catch(() => {}); // 待つ人がいない先取りの失敗は、書き出しのときに取り直す
  const it: Item = { get, state: 'wait', wanted: from?.wanted ?? false, users: from?.users ?? 0, stop: new AbortController(), promise, ok, ng };
  items.set(get, it);
  return it;
}
/** 書き出しが待っているものを先に、空きの分だけ取り始める */
function pump() {
  while (running < LIMIT.parallel) {
    const wait = [...items.values()].filter((x) => x.state === 'wait');
    const it = wait.find((x) => x.users) ?? (!timer && bytes() < LIMIT.bytes ? wait[0] : undefined);
    if (!it) return;
    void run(it);
  }
}
async function run(it: Item) {
  it.state = 'run';
  running++;
  try {
    const f = await it.get(it.stop.signal);
    it.state = 'done';
    // 取っている間に要らなくなったものは持たない
    if (items.get(it.get) === it) it.file = f;
    it.ok(f);
  } catch (e) {
    it.state = 'fail';
    it.ng(e);
  }
  running--;
  pump();
}
function forget(it: Item) {
  if (it.users || it.wanted) return;
  it.stop.abort();
  if (items.get(it.get) === it) items.delete(it.get);
}

/** 今の作品で使う写真を伝える。足りない分を裏で取り、使わなくなった分は手放す。画面を描くたびに呼んでよい */
export function want(shots: Iterable<Shot>) {
  const gets = new Set([...new Set([...shots].flatMap((s) => (s.fetchFull ? [s.fetchFull as Get] : [])))].slice(0, LIMIT.files));
  for (const [g, it] of items) {
    it.wanted = gets.has(g);
    forget(it);
  }
  let more = false;
  for (const g of gets) {
    if (items.has(g)) continue;
    add(g).wanted = true;
    more = true;
  }
  if (!more) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = 0;
    pump();
  }, SETTLE);
}
/** 全部手放す（TOP に戻った・患者を変えた） */
export const drop = () => want([]);

/** 元の写真を受け取る。取ってあればすぐ、取っている途中ならそれを待ち、なければ取る。使い終わったら release */
async function take(get: Get): Promise<File> {
  let it = items.get(get) ?? add(get);
  if (it.state === 'fail') it = add(get, it);
  const early = it.state === 'run' && !it.users; // 裏で取り始めていたもの
  it.users++;
  pump();
  try {
    return await it.promise;
  } catch (e) {
    if (!early) throw e;
    // 裏での取得が失敗したときは、1 度だけ取り直す
    const cur = items.get(get);
    const re = cur && cur !== it ? cur : add(get, it);
    pump();
    return re.promise;
  }
}
function release(get: Get) {
  const it = items.get(get);
  if (!it) return;
  it.users--;
  // 上限を超えている分は、続けて持たない
  if (!it.users && it.file && bytes(it) >= LIMIT.bytes) it.wanted = false;
  forget(it);
}

/**
 * 書き出しに使う写真を元サイズで読み、s.full に入れる。足りない分は 3 枚ずつ並べて取る。
 * 展開はメモリを使うので 1 枚ずつ。途中でやめるときは onStep で例外を投げる。
 */
export async function loadFull(used: Shot[], load: (f: File, s: Shot) => Promise<HTMLCanvasElement>, onStep: (done: number, s: Shot) => void) {
  const need = used.filter((s) => !s.full);
  const files: { get?: Get; file: Promise<File> }[] = [];
  let next = 0;
  try {
    for (const [i, s] of need.entries()) {
      for (; next < Math.min(need.length, i + LIMIT.parallel); next++) {
        const get = need[next].fetchFull as Get | undefined;
        const file = get ? take(get) : Promise.resolve(need[next].file);
        file.catch(() => {});
        files.push({ get, file });
      }
      onStep(i, s);
      const f = await files[i].file;
      onStep(i, s);
      s.full = await load(f, s);
      if (files[i].get) release(files[i].get!);
      files[i].get = undefined;
    }
  } finally {
    for (const f of files) if (f.get) release(f.get);
  }
}

/** まとまりを順に処理する。処理している間に、次の 1 まとまりだけ先に取っておく。use が false を返したらやめる */
export async function inTurn<A, B>(parts: A[], get: (a: A) => Promise<B>, use: (b: B, a: A) => Promise<boolean | void>): Promise<void> {
  let next: Promise<B> | undefined;
  for (const [i, a] of parts.entries()) {
    const b = await (next ?? get(a));
    next = i + 1 < parts.length ? get(parts[i + 1]) : undefined;
    next?.catch(() => {}); // 失敗は、次に受け取るときに伝わる
    if ((await use(b, a)) === false) return;
  }
}
