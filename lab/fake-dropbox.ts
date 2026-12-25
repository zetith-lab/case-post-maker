/**
 * 動作確認用の、にせの Dropbox。fetch を差し替えて、この端末のメモリの中だけで読み書きする（外には何も送らない）。
 * 本体（http://localhost:5176/）のコンソールで：
 *   const f = await import('/lab/fake-dropbox.ts'); await f.install()          … 描いた顔の、架空の患者
 *   await f.install({ real: 'ik' })                                            … testdata の写真（読むだけ）
 * そのあと __cp.top() で TOP を描き直す。f.files で書き込まれたものを見られる。fail で失敗を試せる。
 */
import { fakeRound } from '../src/assistant/sample-face';
import { REAL_SETS } from './real-photos';

export const files = new Map<string, () => Promise<Blob>>();
/** 失敗させたいとき：'upload'（書けない）・'scope'（権限なし）・'thumb'（小さい写真が取れない → 元の写真で読み直す）・'read'（どちらも読めない）と、あと何回失敗させるか */
export const fail: { what: string; times: number; after: number } = { what: '', times: 0, after: 0 };
/** 待ち時間（ミリ秒）。wait＝呼び出しごと、thumb＝縮小版 1 枚ごと、full＝元の写真 1 枚ごと。busy＝あと何回 429 を返すか（retry 秒待つように言う） */
export const opt = { wait: 60, thumb: 0, full: 0, busy: 0, retry: 1 };
/** 元の写真を取った記録（どれを・いつからいつまで・途中でやめたか）。二重に取っていないかを見る */
export const got: { path: string; from: number; to: number; aborted?: boolean }[] = [];
export const calls: { at: string; t: number; status: number }[] = [];
const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((r, x) => {
    const stop = () => (clearTimeout(t), x(new DOMException('aborted', 'AbortError')));
    const t = setTimeout(() => (signal?.removeEventListener('abort', stop), r()), ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
const ROOT = '/症例写真';
const DIR = `${ROOT}/見本医師/銀_99001_ミホン ハナ_鼻尖形成_小鼻縮小`;
const failing = (what: string) => {
  if (fail.what !== what || fail.times <= 0) return false;
  if (fail.after > 0) return fail.after--, false;
  fail.times--;
  return true;
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
/** 大きさを偽るファイル（20MB を超える画像の試験用） */
export const sizes = new Map<string, number>();
const entry = (path: string, tag: 'file' | 'folder') => ({ '.tag': tag, name: path.split('/').pop()!, path_display: path, size: sizes.get(path) ?? 1000 });

function list(path: string, recursive: boolean) {
  const out = new Map<string, 'file' | 'folder'>();
  for (const f of files.keys()) {
    if (!f.startsWith(`${path}/`)) continue;
    const seg = f.slice(path.length + 1).split('/');
    for (let i = 1; i <= (recursive ? seg.length : 1); i++) out.set([path, ...seg.slice(0, i)].join('/'), i === seg.length ? 'file' : 'folder');
  }
  return [...out].map(([p, t]) => entry(p, t));
}
const b64 = async (b: Blob) => {
  const a = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192));
  return btoa(s);
};

export async function install(o: { real?: string } = {}) {
  files.clear();
  if (o.real) {
    const s = REAL_SETS[o.real];
    for (const [k, name] of [[s.before, 'Before'], [s.after, s.after]])
      for (const n of (await (await realFetch(`/lab-photos/${o.real}/${k}`)).json()) as string[])
        files.set(`${DIR}/${name}/${n}`, async () => (await realFetch(`/lab-photos/${o.real}/${k}/${encodeURIComponent(n)}`)).blob());
  } else
    for (const [name, look] of [
      ['Before', { skin: [178, 134, 112], nose: 0.2, seed: 11 }],
      ['2w', { skin: [205, 160, 138], nose: 0.1, seed: 21 }],
      ['1M', { skin: [222, 178, 154], nose: 0, seed: 29 }],
    ] as const)
      for (const [i, s] of fakeRound(`fake-${name}`, { ...look, skin: [...look.skin] as [number, number, number] }).entries())
        files.set(`${DIR}/${name}/IMG_${String(i + 1).padStart(3, '0')}.JPG`, () => new Promise((r) => s.photo.toBlob((b) => r(b!), 'image/jpeg', 0.95)));
  // にせのログインを端末に残さない（残すと、次に開いたとき本物の Dropbox に問い合わせてしまう）
  const KEY = 'case-post-maker-dropbox-v2';
  const mine = localStorage.getItem(KEY);
  localStorage.setItem(KEY, JSON.stringify({ refresh: 'fake' }));
  if (!mine?.includes('"fake"')) addEventListener('pagehide', () => (mine === null ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, mine)), { once: true });
  window.fetch = fake;
}
const realFetch = window.fetch.bind(window);
const fake: typeof fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/dropbox/.test(url) || url.startsWith(location.origin)) return realFetch(input as RequestInfo, init);
  const at = url.replace(/^https:\/\/[^/]+\//, '');
  await sleep(opt.wait, init?.signal);
  const busy = opt.busy > 0 && /thumbnail|download/.test(at);
  calls.push({ at, t: performance.now(), status: busy ? 429 : 200 });
  if (busy) return opt.busy--, new Response('{}', { status: 429, headers: { 'Retry-After': String(opt.retry) } });
  const head = new Headers(init?.headers);
  const arg = JSON.parse(head.get('Dropbox-API-Arg') ?? (typeof init?.body === 'string' ? init.body : '{}') ?? '{}');
  switch (at) {
    case 'oauth2/token': return json({ access_token: 'fake', expires_in: 14400 });
    case '2/users/get_current_account': return json({ name: { display_name: '見本' }, email: '', root_info: { root_namespace_id: '1', home_namespace_id: '1' } });
    case '2/files/get_metadata': return arg.path === ROOT ? json(entry(ROOT, 'folder')) : json({}, 409);
    case '2/files/search_v2': {
      // 名前に検索語を含むフォルダを返す（見つからなければ見本の患者）
      const q = String(arg.query ?? '');
      const dirs = new Set<string>();
      for (const f of files.keys()) {
        const parts = f.split('/');
        for (let i = 2; i < parts.length; i++) if (parts[i - 1].includes(q)) dirs.add(parts.slice(0, i).join('/'));
      }
      const hit = [...dirs];
      return json({ matches: (hit.length ? hit : [DIR]).map((d) => ({ metadata: { metadata: entry(d, 'folder') } })), has_more: false });
    }
    case '2/files/list_folder': return json({ entries: list(arg.path, !!arg.recursive), has_more: false });
    case '2/files/get_thumbnail_batch': {
      const entries = [];
      await sleep(opt.thumb * arg.entries.length, init?.signal);
      for (const e of arg.entries as { path: string }[]) entries.push(failing('thumb') || fail.what === 'read' && fail.times > 0 ? { '.tag': 'failure' } : { '.tag': 'success', thumbnail: await b64(await files.get(e.path)!()) });
      return json({ entries });
    }
    case '2/files/download': {
      const f = files.get(arg.path);
      const log: (typeof got)[number] = { path: arg.path, from: performance.now(), to: 0 };
      got.push(log);
      try {
        await sleep(opt.full, init?.signal);
      } catch (e) {
        log.aborted = true;
        throw e;
      } finally {
        log.to = performance.now();
      }
      if (!f || failing('download') || failing('read')) return json({ error_summary: 'path/not_found/' }, 409);
      return new Response(await f());
    }
    case '2/files/upload': {
      if (failing('scope')) return json({ error_summary: 'missing_scope/' }, 401);
      if (failing('upload')) return json({ error_summary: 'other' }, 500);
      const b = init!.body as Blob;
      let p = arg.path as string;
      for (let i = 1; files.has(p) && arg.mode === 'add'; i++) p = (arg.path as string).replace(/(\.\w+)$/, ` (${i})$1`);
      files.set(p, async () => b);
      return json({ path_display: p });
    }
  }
  throw new Error(`にせの Dropbox にない呼び出し: ${at}`);
};
