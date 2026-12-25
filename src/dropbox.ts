// Dropbox 連携（ブラウザだけで完結。PKCE でログインし、refresh token はこの端末の localStorage に保存）
// 症例写真: /症例写真/<医師>/[【全顔】]院_<カルテ番号>_<カナ>_<術式>/{Before,2w,1M,…}/*.JPG
import { DROPBOX_APP_KEY } from './dropbox-key';

// v2: ログイン時に求める権限をしぼった（v1 のログインは無効にして、ログインし直してもらう）
// 書き込み権限を足したときは上げていない（前からのログインは、読むだけならそのまま使える）
const KEY = 'case-post-maker-dropbox-v2';
/**
 * このアプリが求める権限。書き込み（files.content.write）は、作成済みの画像を書き足す（uploadCreated）のと、
 * _Aligne の設定ファイル（writeAligneJson）にだけ使う。元の症例写真は変更・削除しない。
 */
const SCOPES = 'account_info.read files.metadata.read files.content.read files.content.write';
const VERIFIER = 'case-post-maker-dropbox-verifier';
/** 症例写真の置き場所。この下の全医師のフォルダ（入れ子になっていても）をカルテ番号で検索する */
export const ROOT_NAME = '症例写真';
const ROOT_KEY = 'case-post-maker-dropbox-root';
/** 作成済みの画像を入れるフォルダ（症例写真の下）。患者フォルダと同じ名前が並ぶので、患者の検索からは除く */
export const CREATED_DIR = '作成済症例画像';
/** 新しい保存先: 患者フォルダの直下のサブフォルダ（撮影回や別の患者として数えない） */
export const CREATED_SUB = '作成画像';
/** 設定ファイルのフォルダ（master.ts の MASTER_DIR と同じ場所） */
const ALIGNE_DIR = '_Aligne';

/**
 * 症例写真フォルダの場所。アカウントによって見える場所が違う（例: /症例写真、/チーム名/症例写真）ので、
 * まず /症例写真 を確かめ、なければ Dropbox の検索で「症例写真」という名前のフォルダを探す。見つけた場所は端末に覚える。
 */
let rootPath: string | null = null;
/** 院の設定で決めた症例写真フォルダ（空なら自動で探す） */
let rootOverride: string | null = null;
export function setRootOverride(p: string) {
  const v = p.trim() ? '/' + p.trim().replace(/^\/+|\/+$/g, '') : null;
  if (v === rootOverride) return;
  rootOverride = v;
  rootPath = null;
  folderCache = null;
}
export async function caseRoot(): Promise<string> {
  if (rootOverride) return rootOverride;
  if (rootPath) return rootPath;
  const saved = localStorage.getItem(ROOT_KEY);
  for (const p of [saved, '/' + ROOT_NAME]) {
    if (!p) continue;
    try {
      const md = await rpc('files/get_metadata', { path: p });
      if (md['.tag'] === 'folder') return remember(md.path_display);
    } catch {
      /* 見つからない → 次の候補 */
    }
  }
  const res = await rpc('files/search_v2', {
    query: ROOT_NAME,
    options: { filename_only: true, file_status: 'active', max_results: 100 },
  });
  const hits: string[] = res.matches
    .map((m: { metadata: { metadata: { '.tag': string; name: string; path_display: string } } }) => m.metadata.metadata)
    .filter((md: { '.tag': string; name: string }) => md['.tag'] === 'folder' && md.name === ROOT_NAME)
    .map((md: { path_display: string }) => md.path_display)
    .sort((a: string, b: string) => a.split('/').length - b.split('/').length);
  if (!hits.length) throw new Error(NO_ROOT);
  return remember(hits[0]);
}
export const NO_ROOT =
  'このアカウントでは「症例写真」フォルダが見つかりません。個人の Dropbox で入っているかもしれません。会社のアカウントでログインし直してください。';
function remember(p: string) {
  rootPath = p;
  try {
    localStorage.setItem(ROOT_KEY, p);
  } catch {
    /* 覚えられなくても動く */
  }
  return p;
}
const IMG = /\.(jpe?g|heic|png)$/i;

export interface Entry {
  tag: 'file' | 'folder';
  name: string;
  path: string;
  size?: number;
}
export interface Patient {
  path: string;
  /** 院（銀座・池袋・福岡など。フォルダ名の先頭の欄から） */
  clinic: string;
  doctor: string;
  karte: string;
  kana: string;
  procedures: string;
  fullFace: boolean;
}

let access: { token: string; exp: number } | null = null;
let root: string | null | undefined;

const redirectUri = () => location.origin + location.pathname;
const stored = (): { refresh?: string } => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
};
export const isLoggedIn = () => !!stored().refresh;
/** ログアウトした後の次のログインでは、Dropbox にログインし直してもらう（別のアカウントを選べるように） */
const RELOGIN = 'case-post-maker-dropbox-relogin';

/** この端末のログインを消す（Dropbox 側の許可はそのまま。ログインが切れたときなどに使う） */
function forget() {
  rootPath = null;
  try {
    localStorage.removeItem(ROOT_KEY);
    localStorage.setItem(RELOGIN, '1');
  } catch {
    /* noop */
  }
  localStorage.removeItem(KEY);
  access = null;
  root = undefined;
  acct = null;
}

/**
 * ログアウト。Dropbox 側でもこのアプリの許可（アクセストークンと refresh token）を無効にしてから、端末の記録を消す。
 * 通信できなくても端末の記録は必ず消す。
 */
export async function logout() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const tk = await token();
    await fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tk}` },
      signal: ctl.signal,
    }).finally(() => clearTimeout(t));
  } catch {
    /* 無効にできなくても、端末からは消す */
  }
  forget();
}

const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * 書き込み権限を足すためのログインし直し。どのアカウントで入るかを選び直せるように、Dropbox のログイン画面から始める。
 * いまのログインは新しいログインが済むまで消さない（途中でやめても、読むだけの機能は今までどおり使える）。
 */
export async function loginAgain() {
  localStorage.setItem(RELOGIN, '1');
  await login();
}

/** Dropbox のログイン画面へ移動する（戻ってきたら handleRedirect が続きを行う） */
export async function login() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)).buffer);
  localStorage.setItem(VERIFIER, verifier);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    client_id: DROPBOX_APP_KEY,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    scope: SCOPES,
    redirect_uri: redirectUri(),
    // 許可の画面を毎回出す（どのアカウントで入るのかが画面に出る）
    force_reapprove: 'true',
  });
  // ログアウトした後は、Dropbox にログインし直してもらう（前のアカウントのまま入ってしまわないように）
  if (localStorage.getItem(RELOGIN)) q.set('force_reauthentication', 'true');
  location.href = 'https://www.dropbox.com/oauth2/authorize?' + q;
}

/** ログイン後に ?code= 付きで戻ってきたときの処理。戻り値: ログインした（true）／関係ない（false） */
export async function handleRedirect(): Promise<boolean> {
  const u = new URL(location.href);
  const code = u.searchParams.get('code');
  if (!code && !u.searchParams.get('error')) return false;
  history.replaceState(null, '', redirectUri());
  const verifier = localStorage.getItem(VERIFIER);
  localStorage.removeItem(VERIFIER);
  if (!code || !verifier) throw new Error('Dropbox へのログインが取り消されました');
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({
      code,
      grant_type: 'authorization_code',
      code_verifier: verifier,
      client_id: DROPBOX_APP_KEY,
      redirect_uri: redirectUri(),
    }),
  });
  if (!res.ok) throw new Error(`Dropbox ログイン失敗（${res.status}）`);
  const j = await res.json();
  // 前のアカウントの情報が残らないようにしてから保存する
  forget();
  localStorage.removeItem(RELOGIN);
  localStorage.setItem(KEY, JSON.stringify({ refresh: j.refresh_token }));
  access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return true;
}

async function token() {
  if (access && access.exp > Date.now()) return access.token;
  const refresh = stored().refresh;
  if (!refresh) throw new Error('Dropbox にログインしていません');
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: DROPBOX_APP_KEY }),
  });
  if (res.status === 400 || res.status === 401) {
    forget();
    throw new Error('Dropbox のログインが切れました。もう一度ログインしてください');
  }
  if (!res.ok) throw new Error(`Dropbox に接続できません（${res.status}）`);
  const j = await res.json();
  access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return access.token;
}

/** HTTP ヘッダーに入れる JSON（非 ASCII は \uXXXX にする） */
const headerJson = (v: unknown) => JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/** チームアカウントならチームのルート（チームフォルダが見える場所）を基準にする */
async function pathRoot(): Promise<Record<string, string>> {
  if (root === undefined) await account();
  return root ? { 'Dropbox-API-Path-Root': headerJson({ '.tag': 'root', root }) } : {};
}

export interface Account {
  name: string;
  email: string;
  /** チーム（会社）のアカウントならチーム名。個人のアカウントなら空 */
  team: string;
}
let acct: Promise<Account> | null = null;
/** ログイン中のアカウント（名前・メールアドレス）。一度取ったらログアウトまで使い回す */
export function account(): Promise<Account> {
  if (!acct) {
    const p = (async () => {
      const r = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token()}` },
      });
      if (!r.ok) throw new Error(`Dropbox のアカウント情報を取得できません（${r.status}）`);
      const j = await r.json();
      const info = j.root_info;
      root = info.root_namespace_id !== info.home_namespace_id ? info.root_namespace_id : null;
      return { name: j.name?.display_name ?? '', email: j.email ?? '', team: j.team?.name ?? '' };
    })();
    acct = p;
    p.catch(() => {
      if (acct === p) acct = null; // 失敗したら次に取り直す
    });
  }
  return acct;
}

/** 混み合っていると言われたとき（429）、次に送ってよい時刻。並べて送っているほかの読み込みも、ここまで待つ */
let quietUntil = 0;
const MAX_QUIET = 120;
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const stop = () => (clearTimeout(t), rej(signal!.reason));
    const t = setTimeout(() => (signal?.removeEventListener('abort', stop), res()), ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
/** 読むための呼び出し。回数制限（429）が返ったら Retry-After の秒数だけ待って送り直す（4 回まで） */
async function ask(url: string, init: RequestInit & { signal?: AbortSignal }): Promise<Response> {
  for (let tries = 0; ; tries++) {
    for (let ms; (ms = quietUntil - Date.now()) > 0; ) await pause(ms, init.signal);
    const r = await fetch(url, init);
    if (r.status !== 429 || tries >= 4) return r;
    const sec = Number(r.headers.get('Retry-After')) || 2;
    // 長く待つように言われたときは、画面を止めたままにせず、失敗として伝える
    if (sec > MAX_QUIET) return r;
    quietUntil = Math.max(quietUntil, Date.now() + sec * 1000);
  }
}

async function rpc(endpoint: string, body: unknown) {
  const r = await ask('https://api.dropboxapi.com/2/' + endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...(await pathRoot()) },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Dropbox エラー（${r.status}）: ${(await r.text()).slice(0, 120)}`);
  return r.json();
}

export async function listFolder(path: string, recursive = false): Promise<Entry[]> {
  let res = await rpc('files/list_folder', { path, limit: 2000, ...(recursive ? { recursive } : {}) });
  const out = [...res.entries];
  while (res.has_more) {
    res = await rpc('files/list_folder/continue', { cursor: res.cursor });
    out.push(...res.entries);
  }
  return out.map((e: { '.tag': 'file' | 'folder'; name: string; path_display: string; size?: number }) => ({
    tag: e['.tag'],
    name: e.name,
    path: e.path_display,
    size: e.size,
  }));
}

export async function download(path: string, signal?: AbortSignal): Promise<File> {
  const r = await ask('https://content.dropboxapi.com/2/files/download', {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Dropbox-API-Arg': headerJson({ path }), ...(await pathRoot()) },
    signal,
  });
  if (!r.ok) throw new Error(`ダウンロード失敗（${r.status}）: ${path.split('/').pop()}`);
  const name = path.split('/').pop()!;
  const ext = name.split('.').pop()!.toLowerCase();
  const type = ext === 'png' ? 'image/png' : ext === 'heic' ? 'image/heic' : 'image/jpeg';
  return new File([await r.blob()], name, { type });
}

/**
 * 縮小版（長辺 2048px 以内の JPEG）をまとめて取得する。角度の分類・プレビューはこれで十分。
 * 縮小版が作れないファイル（20MB 超など）は null を返す（呼び出し側で元サイズを取得する）。
 */
export async function thumbnails(paths: string[], onProgress?: (done: number) => void, size = 'w2048h1536', format: 'jpeg' | 'png' = 'jpeg'): Promise<(File | null)[]> {
  const out: (File | null)[] = [];
  for (let i = 0; i < paths.length; i += 25) {
    const chunk = paths.slice(i, i + 25);
    const r = await ask('https://content.dropboxapi.com/2/files/get_thumbnail_batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...(await pathRoot()) },
      body: JSON.stringify({
        entries: chunk.map((path) => ({ path, format, size, mode: 'bestfit' })),
      }),
    });
    if (!r.ok) throw new Error(`縮小版の取得に失敗（${r.status}）: ${(await r.text()).slice(0, 120)}`);
    const j = await r.json();
    j.entries.forEach((e: { '.tag': string; thumbnail?: string }, k: number) => {
      if (e['.tag'] !== 'success' || !e.thumbnail) return out.push(null);
      const bin = atob(e.thumbnail);
      const buf = new Uint8Array(bin.length);
      for (let x = 0; x < bin.length; x++) buf[x] = bin.charCodeAt(x);
      out.push(new File([buf], chunk[k].split('/').pop()!, { type: `image/${format}` }));
    });
    onProgress?.(out.length);
  }
  return out;
}

// ---------- 患者フォルダ ----------
/** フォルダ名の先頭の院の略称 → 表示名 */
const CLINIC_LABEL: Record<string, string> = { 銀: '銀座', 池: '池袋', 福: '福岡', 新: '新宿', 心: '心斎橋' };
export const clinicLabel = (c: string) => CLINIC_LABEL[c] ?? c;

const nfkc = (x: string) => x.normalize('NFKC');
const toKata = (x: string) => x.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const norm = (x: string) => toKata(nfkc(x)).replace(/[\s　]/g, '').toLowerCase();

/**
 * フォルダ名から患者情報を読み取る。例: 【全顔】銀_99001_ミホン ハナ_鼻フル(肋)_貴族猫
 * 「_」で区切り、カルテ番号の欄（数字だけ、または「銀99001」のように院名の後に数字）を探す。
 * その前が院、次が名前（(再) のような括弧の欄は飛ばす）、残りが術式。
 * karte を渡すと、その番号の欄だけを探す。患者フォルダらしくない名前（年の「2025」、撮影回の「1M」など）は null。
 */
export function parsePatient(e: Entry, karte?: string): Patient | null {
  if (e.tag !== 'folder') return null;
  const tag = e.name.match(/^【([^】]*)】/);
  const parts = e.name.replace(/^【[^】]*】\s*/, '').split('_').map((x) => x.trim());
  if (parts.length < 2) return null;
  const numOf = (x: string) => nfkc(x).match(/^(\D*?)(\d{2,})(\D*)$/);
  const i = parts.findIndex((x) => {
    const m = numOf(x);
    return !!m && (karte ? m[2] === karte : true);
  });
  if (i < 0) return null;
  const m = numOf(parts[i])!;
  let j = i + 1;
  while (j < parts.length && /^[(（].*[)）]$/.test(parts[j])) j++;
  const kana = parts[j] ?? '';
  if (!kana && i === 0) return null;
  // 医師 = 症例写真フォルダの次の階層のフォルダ名
  const seg = e.path.split('/').filter(Boolean);
  const r = seg.findIndex((x) => x === ROOT_NAME);
  return {
    path: e.path,
    clinic: [...parts.slice(0, i), m[1]].filter(Boolean).join('_'),
    doctor: r >= 0 && seg[r + 1] && r + 1 < seg.length - 1 ? seg[r + 1] : '',
    karte: m[2],
    kana,
    procedures: parts.slice(j + 1).filter(Boolean).join('_'),
    fullFace: (tag?.[1] ?? '').includes('全'),
  };
}

/** 作成済みの画像のフォルダの中か（同じ患者が二重に出ないように、患者の検索から除く） */
const inCreated = (path: string) => {
  const seg = path.normalize('NFC').split('/');
  return seg.includes(CREATED_DIR) || seg.includes(CREATED_SUB);
};

/** 入力が候補に当たるか、どのくらい近いか（小さいほど上に出す。当たらなければ null） */
function rank(p: Patient, q: string): number | null {
  const n = norm(q);
  if (/^\d+$/.test(n)) {
    if (p.karte === n) return 0;
    if (p.karte.startsWith(n)) return 1 + (p.karte.length - n.length) * 0.01;
    return p.karte.includes(n) ? 3 : null;
  }
  const k = norm(p.kana);
  if (k.startsWith(n)) return 0.5;
  if (k.includes(n)) return 2;
  return norm(p.procedures).includes(n) || norm(p.clinic + clinicLabel(p.clinic)).includes(n) ? 4 : null;
}

/**
 * Dropbox の検索と同じように、入力途中でも候補を出す。カルテ番号でも名前（カナ）でもよい。
 * 症例写真フォルダの下（全院・全医師・入れ子も含む）が対象。番号が同じ別の院・別の医師の患者も、すべて候補に出す。
 */
export async function suggestPatients(q: string): Promise<Patient[]> {
  const n = norm(q);
  if (!n || (/^\d+$/.test(n) && n.length < 2)) return [];
  const root = await caseRoot();
  const found: Entry[] = [];
  const take = (r: { matches: { metadata: { metadata: { '.tag': string; name: string; path_display: string } } }[] }) => {
    for (const mt of r.matches) {
      const md = mt.metadata.metadata;
      if (md['.tag'] === 'folder' && !inCreated(md.path_display)) found.push({ tag: 'folder', name: md.name, path: md.path_display });
    }
  };
  let res = await rpc('files/search_v2', {
    // ひらがなで入れてもカタカナのフォルダ名に当たるように
    query: toKata(nfkc(q)).trim(),
    options: { path: root, filename_only: true, file_status: 'active', max_results: 200 },
  });
  take(res);
  while (res.has_more && found.length < 400) {
    res = await rpc('files/search/continue_v2', { cursor: res.cursor });
    take(res);
  }
  let hits = collect(found, q);
  // 検索で当たらないとき（索引の遅れ、区切り方の違いなど）は、各医師のフォルダを直接一覧して探す
  if (!hits.length) hits = collect(await allFolders(), q);
  return hits.slice(0, 40);
}

/** カルテ番号の患者を、院（症例写真フォルダ）を問わず Dropbox 全体から探す（TOP の見本用） */
export async function findPatientAnywhere(karte: string): Promise<Patient | null> {
  const found: Entry[] = [];
  let res = await rpc('files/search_v2', { query: karte, options: { filename_only: true, file_status: 'active', max_results: 100 } });
  for (;;) {
    for (const mt of res.matches as { metadata: { metadata: { '.tag': string; name: string; path_display: string } } }[]) {
      const md = mt.metadata.metadata;
      if (md['.tag'] === 'folder' && !inCreated(md.path_display)) found.push({ tag: 'folder', name: md.name, path: md.path_display });
    }
    if (!res.has_more || found.length >= 200) break;
    res = await rpc('files/search/continue_v2', { cursor: res.cursor });
  }
  return collect(found, karte).find((p) => p.karte === karte) ?? null;
}

function collect(entries: Entry[], q: string): Patient[] {
  const out: { p: Patient; r: number }[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.path)) continue;
    const p = parsePatient(e);
    const r = p && rank(p, q);
    if (p && r !== null) {
      seen.add(e.path);
      out.push({ p, r });
    }
  }
  return out.sort((a, b) => a.r - b.r || a.p.karte.localeCompare(b.p.karte)).map((x) => x.p);
}

/** /症例写真 の下の各医師フォルダの中身（患者フォルダの候補）。この画面を開いている間は使い回す */
let folderCache: Entry[] | null = null;
async function allFolders(): Promise<Entry[]> {
  if (!folderCache) {
    const doctors = (await listFolder(await caseRoot())).filter((e) => e.tag === 'folder' && !inCreated(e.path));
    const lists = await Promise.all(doctors.map((d) => listFolder(d.path).catch(() => [] as Entry[])));
    folderCache = lists.flat().filter((e) => e.tag === 'folder');
  }
  return folderCache;
}

/**
 * 症例写真フォルダの下の患者フォルダを全部集める（術式マスタの抜け確認用）。
 * 患者フォルダに見えないフォルダ（医師・年など）だけ下へたどり、患者フォルダの中（撮影回）には入らない。
 * 「_」で始まるフォルダ（_Aligne など）と作成済みのフォルダは見ない。読むのはフォルダ名だけで、写真はダウンロードしない。
 */
export async function scanPatients(onProgress?: (folders: number, patients: number) => void): Promise<Patient[]> {
  const out: Patient[] = [];
  let folders = 0;
  let level: string[] = [await caseRoot()];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 6) {
      const lists = await Promise.all(level.slice(i, i + 6).map((p) => listFolder(p).catch(() => [] as Entry[])));
      for (const e of lists.flat()) {
        if (e.tag !== 'folder' || e.name.startsWith('_') || inCreated(e.path)) continue;
        folders++;
        const p = depth > 0 ? parsePatient(e) : null; // 1階層目は医師のフォルダ
        if (p) out.push(p);
        else next.push(e.path);
      }
      onProgress?.(folders, out.length);
    }
    level = next;
  }
  return out;
}

export interface Session {
  name: string; // Before / 2w / 1M / … / (直下)
  files: Entry[];
}

/** 患者フォルダの中身を「撮影回ごと」にまとめる */
export async function sessions(p: Patient): Promise<Session[]> {
  const top = await listFolder(p.path);
  const out: Session[] = [];
  const loose = top.filter((e) => e.tag === 'file' && IMG.test(e.name));
  if (loose.length) out.push({ name: '(直下)', files: loose });
  const folders = top.filter((e) => e.tag === 'folder' && e.name.normalize('NFC') !== CREATED_SUB);
  const lists = await Promise.all(folders.map((f) => listFolder(f.path)));
  folders.forEach((f, i) => {
    const files = lists[i].filter((e) => e.tag === 'file' && IMG.test(e.name));
    if (files.length) out.push({ name: f.name, files });
  });
  return out.sort((a, b) => order(a.name) - order(b.name));
}

const ORDER = ['before', '(直下)', 'justafter', '1week', '1w', '2w', '1m', '3m', '6m', '1y'];
function order(name: string) {
  const i = ORDER.indexOf(name.toLowerCase().replace(/\s/g, ''));
  return i < 0 ? 50 : i;
}
export const isBefore = (s: Session) => /^before$|術前/i.test(s.name);

// ---------- 書き込み（作成済みの画像・設定ファイルだけ） ----------
/** 書き込みの権限がない（ログインし直すと直る） */
export class NeedRelogin extends Error {
  constructor() {
    super('保存するには一度ログインし直してください。');
  }
}
/** 単純なアップロードで送れる大きさの上限 */
const MAX_UPLOAD = 150 * 1000 * 1000;

/** 書き込みの失敗を、使う人に分かる言葉にする */
function writeError(status: number, body: string): Error {
  if (/missing_scope|required scope/i.test(body)) return new NeedRelogin();
  if (/insufficient_space|over_quota/.test(body)) return new Error('Dropbox の空き容量が足りません。');
  if (/no_write_permission|access_denied|no_permission/.test(body))
    return new Error('このアカウントでは「症例写真」フォルダに書き込めません（閲覧のみ）。フォルダの持ち主に編集できるようにしてもらってください。');
  if (status === 429 || status >= 500) return new Error('Dropbox が混み合っています。少し待ってからもう一度お試しください。');
  return new Error(`Dropbox に保存できませんでした（${status}）: ${body.slice(0, 120)}`);
}

/** 通信そのものの失敗（圏外など）を分かる言葉にする */
async function online<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TypeError) throw new Error('Dropbox につながりません。ネットの接続を確かめてください。');
    throw e;
  }
}

async function upload(path: string, data: Blob, how: { mode: 'add' | 'overwrite'; autorename: boolean }): Promise<string> {
  if (data.size >= MAX_UPLOAD) throw new Error('ファイルが大きすぎて保存できません（150MB まで）。');
  for (let tries = 0; ; tries++) {
    const r = await fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await token()}`,
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': headerJson({ path, ...how }),
        ...(await pathRoot()),
      },
      body: data,
    });
    if (r.ok) return (await r.json()).path_display ?? path;
    // 混み合っているときは、言われた秒数だけ待って送り直す（2回まで）
    if (r.status === 429 && tries < 2) {
      const sec = Number(r.headers.get('Retry-After')) || 2;
      await new Promise((res) => setTimeout(res, Math.min(sec, 15) * 1000));
      continue;
    }
    throw writeError(r.status, await r.text());
  }
}

/** フォルダ名の一部に使えない文字を置き換える（_ は日付・撮影回・作ったものの区切りに使う） */
const part = (x: string) => x.normalize('NFC').replace(/[\\/:*?"<>|_\s\u0000-\u001f]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || '-';
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** 患者の作成画像フォルダ（新しい保存先）: <患者フォルダ>/作成画像 */
export const createdRoot = (p: Patient): string => `${p.path}/${CREATED_SUB}`;

/** 以前の保存先（読むだけ。移動も削除もしない）: 症例写真/作成済症例画像/<医師フォルダ名>/<患者フォルダ名> */
async function legacyCreatedRoot(p: Patient): Promise<string> {
  const base = await caseRoot();
  const seg = p.path.split('/').filter(Boolean);
  const under = p.path.toLowerCase().startsWith(base.toLowerCase() + '/');
  const rel = under ? seg.slice(base.split('/').filter(Boolean).length) : [];
  const doctor = (rel.length > 1 ? rel[0] : p.doctor) || '医師不明';
  return `${base}/${CREATED_DIR}/${doctor}/${seg[seg.length - 1]}`;
}

/** 保存先のフォルダ（3つのモードで同じ。確認の表示にも使う）: <患者フォルダ>/作成画像/<YYYY-MM-DD>_<撮影回>_<作ったもの> */
export const createdFolder = (p: Patient, o: { rounds: string[]; what: string; date?: Date }): string =>
  `${createdRoot(p)}/${ymd(o.date ?? new Date())}_${o.rounds.map(part).join('・') || '-'}_${part(o.what)}`;

/**
 * 作った画像を作成済みのフォルダに書き足す。
 * 置き場所: <患者フォルダ>/作成画像/<YYYY-MM-DD>_<撮影回>_<作ったもの>/
 * 上書き・削除はしない（同じ名前があれば Dropbox が「(1)」を付けて別に保存する）。
 * rounds は撮影回のフォルダ名（経過シートのように複数あれば「・」でつなぐ）。onSaved は1枚保存できるたびに呼ぶ。
 */
export async function uploadCreated(
  p: Patient,
  o: { rounds: string[]; what: string; date?: Date },
  files: File[],
  onSaved?: (done: number, path: string) => void,
): Promise<{ folder: string; paths: string[] }> {
  return online(async () => {
    const folder = createdFolder(p, o);
    const paths: string[] = [];
    // 同じフォルダへ同時に書くと Dropbox に断られることがあるので、1枚ずつ送る
    for (const f of files) {
      paths.push(await upload(`${folder}/${f.name}`, f, { mode: 'add', autorename: true }));
      onSaved?.(paths.length, paths[paths.length - 1]);
    }
    return { folder, paths };
  });
}

export interface Created {
  /** YYYY-MM-DD */
  date: string;
  /** 撮影回（フォルダ名に書かれたもの。複数なら「・」でつないだもの） */
  round: string;
  what: string;
  /** 画像の枚数 */
  count: number;
  path: string;
}
/** 患者の作成済みの一覧（新しい順）。まだないとき・読めないときは空 */
export async function listCreated(p: Patient): Promise<Created[]> {
  const read = async (root: string): Promise<Created[]> => {
    try {
      const depth = root.split('/').length;
      const by = new Map<string, Created>();
      for (const e of await listFolder(root, true)) {
        const seg = e.path.split('/');
        if (e.tag !== 'file' || !IMG.test(e.name) || seg.length !== depth + 2) continue;
        const m = seg[depth].normalize('NFC').match(/^(\d{4}-\d{2}-\d{2})_([^_]+)_(.+)$/);
        if (!m) continue;
        const path = seg.slice(0, -1).join('/');
        const c = by.get(path) ?? { date: m[1], round: m[2], what: m[3], count: 0, path };
        c.count++;
        by.set(path, c);
      }
      return [...by.values()];
    } catch {
      return [];
    }
  };
  // 新しい保存先と、以前の保存先の両方を読む（以前のものはそのまま残す）
  const [a, b] = await Promise.all([read(createdRoot(p)), legacyCreatedRoot(p).then(read, () => [] as Created[])]);
  return [...a, ...b].sort((x, y) => y.date.localeCompare(x.date));
}
/** 作成済みが、その撮影回のものか */
export const createdOf = (c: Created, round: string) => {
  const n = part(round).toLowerCase();
  return c.round.toLowerCase() === n || c.round.toLowerCase().split('・').includes(n);
};

/** _Aligne の中の JSON ファイルの場所。ほかの場所や術式マスタを書き換えないよう、「○○.json」というファイル名だけを受け付ける */
async function alignePath(name: string) {
  if (!/^[^\\/:*?"<>|\u0000-\u001f]+\.json$/i.test(name) || name.includes('..') || name.startsWith('.')) throw new Error(`使えないファイル名です: ${name}`);
  return `${await caseRoot()}/${ALIGNE_DIR}/${name}`;
}
/** 症例写真/_Aligne/<name> を読む。ファイルがまだなければ null。読めない・中身が壊れているときはエラー */
export async function readAligneJson<T = unknown>(name: string): Promise<T | null> {
  return online(async () => {
    const path = await alignePath(name);
    const r = await fetch('https://content.dropboxapi.com/2/files/download', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token()}`, 'Dropbox-API-Arg': headerJson({ path }), ...(await pathRoot()) },
    });
    if (!r.ok) {
      const body = await r.text();
      if (r.status === 409 && /not_found/.test(body)) return null;
      throw new Error(`${name} を読めません（${r.status}）`);
    }
    try {
      return JSON.parse(await r.text()) as T;
    } catch {
      throw new Error(`${name} の中身が壊れていて読めません`);
    }
  });
}
/** 症例写真/_Aligne/<name> に書く（ここだけは上書きする）。権限がなければ NeedRelogin */
export async function writeAligneJson(name: string, obj: unknown): Promise<void> {
  await online(async () => {
    const json = JSON.stringify(obj, null, 2);
    if (json === undefined) throw new Error('保存する中身がありません');
    await upload(await alignePath(name), new Blob([json]), { mode: 'overwrite', autorename: false });
  });
}
