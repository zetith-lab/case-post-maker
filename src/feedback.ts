/**
 * ご意見・改善の提案を送る。
 * 送り先は Google フォーム（回答はフォームにつないだスプレッドシートにたまる）。
 * 送るのは入力した文字と、どの画面から送ったか・アプリの版・端末の種類だけ。写真は送らない。
 */
import { icon } from './icons';

/** Google フォームの送り先。FORM_ID が空のうちは送れない（ボタンは出るが案内だけ出す） */
const FORM_ID = '1FAIpQLSef_5ETXT9p7BPgfqQmHeMK1xOvpQTDJ29Se3CRf0OyCb0VeQ';
const ENTRY = {
  kind: 'entry.764905528', // 種類（選択式）
  body: 'entry.793086939', // 内容
  name: 'entry.1326062286', // お名前
  screen: 'entry.189761340', // 画面
  device: 'entry.754893214', // 版・端末
};

const KINDS = ['使いにくい・わかりにくい', '不具合・おかしな動き', 'こうしてほしい（要望）', 'その他'];
const SCREEN_LABEL: Record<string, string> = {
  top: 'TOP（患者を探す）',
  patient: '撮影回を選ぶ',
  local: '端末の写真',
  make: '目的を選ぶ',
  suggest: '写真の提案（比較ペア）',
  single: '写真の提案（単体）',
  sheet: '経過シート',
  edit: '位置・ぼかしの調整',
  finish: '仕上げ',
  export: '書き出し',
  stock: '複数症例',
  profiles: '院・医師',
  templates: 'テンプレート',
  logos: 'ロゴ・素材',
  master: '術式マスタ',
  prompt: '依頼文',
  'as-patient': 'アシスタント：撮影回を選ぶ',
  'as-types': 'アシスタント：型を選ぶ',
  'as-photos': 'アシスタント：写真',
  'as-edit': 'アシスタント：位置・ぼかしの調整',
  'as-export': 'アシスタント：書き出し',
  'as-edittype': 'アシスタント：型を作る・直す',
  'as-manage': 'アシスタント：型の並べ替え・隠す',
  manual: 'カスタム',
  'as-save': 'ダウンロード：撮影回を選ぶ',
  'as-save-pick': 'ダウンロード：写真を選ぶ',
};
const NAME_KEY = 'aligne-feedback-name-v1';
const QUEUE_KEY = 'aligne-feedback-queue-v1';

type Item = { kind: string; body: string; name: string; screen: string; device: string };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const h = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};

export const feedbackReady = () => !!FORM_ID;

/** 見出しの右に置くボタン（押すとどの画面からでも開く） */
export const feedbackBtn = () => `<button class="ib" data-fb aria-label="ご意見・改善の提案を送る">${icon('msg')}</button>`;

async function post(it: Item) {
  const p = new URLSearchParams();
  p.set(ENTRY.kind, it.kind);
  p.set(ENTRY.body, it.body);
  p.set(ENTRY.name, it.name);
  p.set(ENTRY.screen, it.screen);
  p.set(ENTRY.device, it.device);
  // Google フォームは返事を読ませてくれない（no-cors）。届いたかは「通信できたか」で判断する
  await fetch(`https://docs.google.com/forms/d/e/${FORM_ID}/formResponse`, { method: 'POST', mode: 'no-cors', body: p });
}

const readQueue = (): Item[] => {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
};
const writeQueue = (q: Item[]) => (q.length ? localStorage.setItem(QUEUE_KEY, JSON.stringify(q)) : localStorage.removeItem(QUEUE_KEY));

/** ネットがなくて送れなかった分を、つながったときに送り直す */
export async function flushFeedback() {
  if (!FORM_ID || !navigator.onLine) return;
  const q = readQueue();
  while (q.length) {
    try {
      await post(q[0]);
    } catch {
      break;
    }
    q.shift();
    writeQueue(q);
  }
}

function device(): string {
  const ua = navigator.userAgent;
  const os = /iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1 ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : 'その他';
  const app = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone ? 'ホーム画面' : 'ブラウザ';
  const ver = document.querySelector<HTMLScriptElement>('script[src*="index-"]')?.src.match(/index-([\w-]+)\.js/)?.[1] ?? 'dev';
  return `${os}・${app}・${ver}・${innerWidth}×${innerHeight}`;
}

export function openFeedback(screen: string, toast: (m: string) => void) {
  if (!FORM_ID) {
    toast('送り先（Google フォーム）がまだ設定されていません');
    return;
  }
  const where = SCREEN_LABEL[screen] ?? screen;
  const ov = h(`<div class="overlay sheet-wrap"><div class="sheet fb" role="dialog" aria-label="ご意見・改善の提案">
    <div class="grab"></div>
    <div class="sheet-h"><b>ご意見・改善の提案</b><button class="ib" id="fbClose" aria-label="閉じる">${icon('close')}</button></div>
    <p class="note">使っていて気になったこと、こうだと使いやすい、などを気軽に送ってください。</p>
    <div class="chips wrap" id="fbKind">${KINDS.map((k, i) => `<button class="chip ${i === 0 ? 'on' : ''}" data-k="${esc(k)}">${esc(k)}</button>`).join('')}</div>
    <label class="fld"><span>内容</span><textarea id="fbBody" rows="6" placeholder="例: 仕上げ画面で、ロゴの大きさをもう少し細かく変えたい"></textarea></label>
    <p class="alert">${icon('warn', 18)}<span>患者様のお名前・カルテ番号は書かないでください。写真は送られません。</span></p>
    <label class="fld"><span>お名前（任意）</span><input id="fbName" type="text" autocomplete="name" value="${esc(localStorage.getItem(NAME_KEY) || '')}"></label>
    <p class="note">いまの画面（${esc(where)}）と、アプリの版・端末の種類も一緒に送ります。</p>
    <button class="btn" id="fbSend" disabled>送る</button></div></div>`);
  let kind = KINDS[0];
  const q = <T extends HTMLElement>(s: string) => ov.querySelector(s) as T;
  const body = q<HTMLTextAreaElement>('#fbBody');
  const send = q<HTMLButtonElement>('#fbSend');
  ov.querySelectorAll<HTMLButtonElement>('#fbKind .chip').forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.k!;
      ov.querySelectorAll('#fbKind .chip').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
  body.oninput = () => (send.disabled = !body.value.trim());
  const close = () => {
    if (body.value.trim() && !confirm('書きかけの内容を閉じますか？')) return;
    ov.remove();
  };
  q('#fbClose').onclick = close;
  ov.onclick = (e) => e.target === ov && close();
  send.onclick = async () => {
    const name = q<HTMLInputElement>('#fbName').value.trim();
    localStorage.setItem(NAME_KEY, name);
    const it: Item = { kind, body: body.value.trim(), name, screen: where, device: device() };
    send.disabled = true;
    send.textContent = '送っています…';
    try {
      if (!navigator.onLine) throw new Error('offline');
      await post(it);
      toast('送りました。ありがとうございます');
    } catch {
      writeQueue([...readQueue(), it]);
      toast('ネットにつながっていないため、次につながったときに送ります');
    }
    ov.remove();
  };
  document.body.append(ov);
  setTimeout(() => body.focus(), 50);
}
