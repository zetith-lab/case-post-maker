/**
 * 守屋先生モードの鍵。TOP の「Aligne」を続けて 5 回押すと、鍵を入れる画面が出る。
 *
 * 鍵そのものはどこにも残さない。院の Dropbox の _Aligne/守屋先生モード.json に、鍵から作った照合用の値だけを置く。
 * ファイルがまだなければ、最初に開いた人が鍵を決める。鍵を忘れたら、このファイルを消せば決め直せる。
 * 画面を隠すためのもので、写真を守る仕組みではない（写真は Dropbox のログインで守られている）。
 */
import * as dbx from '../dropbox';
import { toast } from '../ui/motion';

const FILE = '守屋先生モード.json';
const KEY = 'aligne-post-open-v1';
const ROUNDS = 300_000;
interface Lock { v: 1; salt: string; hash: string }

let open = false;
try {
  open = localStorage.getItem(KEY) === '1';
} catch {
  /* 覚えられない端末では、開くたびに鍵を入れる */
}
export const postOpen = () => open;
function setOpen(v: boolean) {
  open = v;
  try {
    if (v) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* 覚えられなくても、閉じるまでは使える */
  }
}

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hashOf(key: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(key.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: ROUNDS }, k, 256));
}
async function readLock(): Promise<Lock | null> {
  const x = await dbx.readAligneJson<Partial<Lock>>(FILE);
  if (!x) return null;
  if (x.v !== 1 || typeof x.salt !== 'string' || typeof x.hash !== 'string') throw new Error(`${FILE} の中身が壊れていて読めません`);
  return x as Lock;
}

/** 続けて 5 回押したら true（間が 0.8 秒より空いたら数え直す） */
let n = 0, at = 0;
export function knocked(): boolean {
  const t = performance.now();
  n = t - at < 800 ? n + 1 : 1;
  at = t;
  if (n < 5) return false;
  n = 0;
  return true;
}

/** 鍵の画面。開け閉めが変わったら changed */
export async function askKey(changed: () => void) {
  if (document.querySelector('.pk-dlg')) return;
  const el = document.createElement('div');
  el.className = 'as sv-dlg pk-dlg';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '鍵');
  el.innerHTML = '<div class="box"></div>';
  const box = el.firstElementChild as HTMLElement;
  const close = () => {
    el.remove();
    removeEventListener('keydown', key, true);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation(), close();
  };
  addEventListener('keydown', key, true);
  document.body.append(el);
  const show = (html: string, act = '', name = '閉じる') => {
    box.innerHTML = `${html}<div class="acts"><button type="button" class="ln" data-x>${name}</button>${act}</div>`;
    box.querySelector<HTMLElement>('[data-x]')!.onclick = close;
    (box.querySelector<HTMLElement>('input') ?? box.querySelector<HTMLElement>('[data-x]')!).focus();
  };

  if (open) {
    show('<h3>AKI Studio を隠す</h3><p>この端末の TOP から消します。もう一度出すには、鍵が必要です。</p>', '<button class="go" data-ok>隠す</button>', 'やめる');
    box.querySelector<HTMLElement>('[data-ok]')!.onclick = () => (setOpen(false), close(), changed(), toast('AKI Studio を隠しました'));
    return;
  }
  if (!dbx.isLoggedIn()) return show('<h3>鍵</h3><p>先に Dropbox にログインしてください。</p>');
  show('<h3>鍵</h3><p>確認しています</p>');
  let lock: Lock | null;
  try {
    lock = await readLock();
  } catch (e) {
    console.error(e);
    return void (el.isConnected && show('<h3>鍵</h3><p>鍵を確認できませんでした。ネットにつないで、もう一度開いてください。</p>'));
  }
  if (!el.isConnected) return;
  const field = (id: string, label: string) =>
    `<label class="pk-f"><span>${label}</span><input id="${id}" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"></label>`;
  show(
    lock ? `<h3>鍵を入力</h3>${field('pk1', '鍵')}<p class="warn" role="alert" hidden></p>` : `<h3>鍵を決める</h3><p>まだ鍵がありません。6 文字以上で決めてください。ほかの端末でも同じ鍵で開きます。</p>${field('pk1', '新しい鍵')}${field('pk2', 'もう一度')}<p class="warn" role="alert" hidden></p>`,
    `<button class="go" data-ok>${lock ? '開く' : 'この鍵に決める'}</button>`,
    'やめる',
  );
  const a = box.querySelector<HTMLInputElement>('#pk1')!, b = box.querySelector<HTMLInputElement>('#pk2');
  const ok = box.querySelector<HTMLButtonElement>('[data-ok]')!, err = box.querySelector<HTMLElement>('[role=alert]')!;
  const bad = (t: string) => {
    err.textContent = t;
    err.hidden = false;
    ok.disabled = false;
    a.select();
  };
  const go = async () => {
    if (ok.disabled) return;
    err.hidden = true;
    if (!a.value) return bad('鍵を入力してください');
    if (!lock && a.value.length < 6) return bad('6 文字以上にしてください');
    if (b && a.value !== b.value) return bad('2 つの鍵が違います');
    ok.disabled = true;
    try {
      if (lock) {
        if ((await hashOf(a.value, lock.salt)) !== lock.hash) return bad('鍵が違います');
      } else {
        const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await hashOf(a.value, salt);
        // 決めている間に、ほかの端末で決まっていたら上書きしない
        if (await readLock()) return bad('ほかの端末で鍵が決まりました。閉じて、その鍵で開いてください');
        await dbx.writeAligneJson(FILE, { v: 1, salt, hash } satisfies Lock);
      }
    } catch (e) {
      console.error(e);
      return bad(`できませんでした。${String((e as Error).message ?? e)}`);
    }
    // 待っている間に閉じたら、開けない
    if (!el.isConnected) return;
    setOpen(true);
    close();
    changed();
    toast('AKI Studio を出しました');
  };
  ok.onclick = () => void go();
  box.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target instanceof HTMLInputElement) e.preventDefault(), void go();
  };
}
