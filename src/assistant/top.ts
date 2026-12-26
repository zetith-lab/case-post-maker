/** TOP：4 つの入口（シンプル・アシスタント・カスタム・ダウンロード）と、患者を探す */
import { builtinType } from '../doc/catalog';
import { addLayers, newLayer, updatePage } from '../doc/model';
import type { Doc } from '../doc/types';
import * as dbx from '../dropbox';
import { feedbackBtn } from '../feedback';
import { icon } from '../icons';
import * as PF from '../profile';
import { toast } from '../ui/motion';
import { startManual } from './manual-bridge';
import { esc, num, on, pic, put, view } from './parts';
import { openManage } from './manage';
import { openPatient } from './patient';
import { addFixed, BIG, dropFixed, fixedPages, fixedUrl, MAX_FIXED, postNow, TODO } from './post';
import { askKey, knocked, postOpen } from './post-key';
import { loadPost, openWork } from './drafts';
import { setTalk } from './propose';
import { openSave } from './save';
import { senzaiBox } from './senzai';
import { dropManual, listWorks, MAX_WORKS, workTitle } from './works';
import { entry, host, loadSample, loadWork, reset, roundWord, S, sampleDoc, sampleLabel, sampleReady, setEntry, useRoot, type Entry, type Mode, type Recent } from './state';

const ENT: Record<Entry, [title: string, sub: string, flow: string[]]> = {
  moriya: ['シンプル', '投稿用の比較ペアや表紙と、投稿の依頼文を作る', ['撮影回', '目的', '写真', '仕上げ', '書き出し・依頼文']],
  assistant: ['アシスタント', '院の Canva の写真欄に合う大きさで、写真だけ出す', ['撮影回', '型', '写真', '書き出し・術式名のコピー']],
  manual: ['カスタム', 'テキスト・図形・ロゴ・ページまで、自分で組む', ['撮影回', 'テキストや図形を置く', '書き出し']],
  post: ['守屋先生', '症例投稿を、写真・術式・価格が入った状態から作る', ['撮影回', '文字を直す', '書き出し']],
  save: ['ダウンロード', '元の写真や作成済みの画像を、そのまま保存する', ['撮影回', '写真', '保存']],
};
let query = '';
/** 患者を読み込んだら検索の文字を消す（次に TOP を開いたとき、最近の患者と続きからが出るように） */
export const clearQuery = () => void (query = '');
let who = '';
/** 入口の絵は毎回同じなので、1 度だけ作る */
const arts = new Map<Mode, { doc: Doc; pages: number }>();
function art(m: Entry): string {
  if (m === 'save' || m === 'post') return '';
  // 見本は院の患者の写真。そろうまで（ログイン前も）絵は出さない
  if (!sampleReady()) return '';
  let a = arts.get(m);
  if (!a) {
    // 見本はどれも正面
    const t = builtinType(m === 'assistant' ? 'campaign' : 'face-pair')!;
    let doc = sampleDoc(m === 'moriya' ? t : { ...t, angles: ['front'] });
    if (m === 'manual') {
      // 縦長 1080×1350：上に比較ペア（1080×1080）、下の帯に見出しと経過
      const p = { ...doc.pages[0], h: 1350 };
      // 背景は黒（写真の左右に余白が出ても目立たない）。下の帯だけクリーム色
      doc = updatePage(doc, p.id, { h: p.h, bg: '#000000' });
      const base = { align: 'center' as const, x: 60, w: 960 };
      doc = addLayers(doc, p.id, [
        newLayer('shape', p, { shape: 'rect', fill: '#f3eee6', x: 0, y: 1080, w: 1080, h: 270 }),
        newLayer('shape', p, { shape: 'rect', fill: '#b08d57', x: 500, y: 1128, w: 80, h: 4 }),
        newLayer('text', p, { ...base, text: '症例のご紹介', color: '#3b3129', size: 66, weight: 700, letterSpacing: 6, y: 1150, h: 96 }),
        newLayer('text', p, { ...base, text: `術前 → ${roundWord(sampleLabel())}`, color: '#8a7663', size: 38, weight: 400, letterSpacing: 2, y: 1254, h: 56 }),
      ]);
    }
    arts.set(m, (a = { doc, pages: m === 'manual' ? 1 : 2 }));
  }
  return a.doc.pages.slice(0, a.pages).map((p) => pic(a.doc, p, 168)).join('');
}

const time = (iso: string) => `${host.dateLabel(iso)} ${new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
/** その患者の途中の作業（① と ② のうち、新しいほう） */
function workOf(p: dbx.Patient): { mode: 'moriya' | 'assistant'; at: string; text: string } | null {
  const m = host.moriyaWork(p.path), a = loadWork(p.path);
  if (a && (!m || a.at > m.at)) return { mode: 'assistant', at: a.at, text: `アシスタント・${a.type.name}` };
  return m && { mode: 'moriya', at: m.at, text: `シンプル・${m.text}` };
}
/** 途中の投稿の見出し（まだなら、そのことを書く） */
const postTitle = (d: Doc) => {
  const t = (d.pages[0]?.layers ?? []).map((l) => (l.kind === 'text' && l.name === BIG ? l.text : '')).join('');
  return !t || t === TODO.catch ? '見出しはまだ入れていません' : t;
};
const resume = (p: dbx.Patient, mode: 'moriya' | 'assistant') => (mode === 'moriya' ? host.go.moriya(p, true) : openPatient(p, 'types', true));
const open = (p: dbx.Patient) => (entry.mode === 'save' ? void openSave(p) : entry.mode === 'moriya' ? host.go.moriya(p) : openPatient(p, entry.mode === 'manual' ? 'manual' : entry.mode === 'post' ? 'post' : 'types'));

export function showTop(error = '') {
  // 読み込みの途中で TOP に戻ったら、そこでやめる
  if (S.load) reset(null, []);
  useRoot();
  const logged = dbx.isLoggedIn();
  const noRoot = logged && error === dbx.NO_ROOT;
  const m = entry.mode;
  // 見本の写真を裏で読む。そろったら、まだ TOP にいれば描き直す
  if (logged && !sampleReady())
    void loadSample(() => {
      arts.clear();
      if (document.querySelector('.ent')) showTop();
    });
  const first = m === 'assistant' && !entry.clinicId;
  const recent = host.recent();
  const ent = (k: Entry) =>
    `<button class="ent ${k === m ? 'on' : ''}" data-mode="${k}" aria-pressed="${k === m}"><h2>${ENT[k][0]}</h2><small>${ENT[k][1]}</small>${k === m && art(k) ? `<span class="ent-art">${art(k)}</span>` : ''}</button>`;
  const warn = (t: string) => `<p class="alert">${icon('warn', 18)}<span>${esc(t)}</span></p>`;

  // 検索の上の 1 段だけが、入口ごとに違う
  const head = () => {
    if (m === 'assistant')
      return `<div class="hd"><h3>${first ? '院を選ぶ' : '院'}</h3><small>${first ? '最初に 1 回だけ選びます。次からはこの院で開きます' : 'この端末で覚えています'}</small></div>
        <div class="segs">${PF.clinics.map((c) => `<button data-clinic="${esc(c.id)}" aria-pressed="${c.id === entry.clinicId}" class="${c.id === entry.clinicId ? 'on' : ''}">${esc(c.name)}</button>`).join('')}</div>`;
    if (m === 'moriya') {
      const r = recent.find((x) => host.moriyaWork(x.p.path));
      const w = r && host.moriyaWork(r.p.path);
      if (!r || !w || !logged) return '';
      return `<div class="hd"><h3>シンプルの続き</h3><small>${time(w.at)} まで</small></div>
        <div class="cont">${w.art.length ? `<div class="six">${w.art.map((x) => `<span class="${x.use ? '' : 'yet'}">${put(x.canvas)}<small>${esc(x.label)}</small></span>`).join('')}</div>` : ''}
        <div class="hd" style="align-items:center"><span><b>${esc(r.p.kana || '—')}</b>　<small class="num">${esc(r.p.karte)}</small><small style="display:block">${esc(w.text)}</small></span><button class="go" data-cont>続きから</button></div></div>`;
    }
    if (m === 'save') return '';
    if (m === 'post') {
      const f = fixedPages();
      // いちばん新しい途中の投稿
      const r = recent.map((x) => ({ x, w: loadPost(x.p.path) })).filter((v) => v.w).sort((a, b) => b.w!.at.localeCompare(a.w!.at))[0];
      const blank = loadPost('');
      return `${r && logged ? `<div class="hd"><h3>途中の投稿</h3><small>${time(r.w!.at)} まで</small></div>
        <div class="cont"><div class="hd" style="align-items:center"><span><b>${esc(r.x.p.kana || '—')}</b>　<small class="num">${esc(r.x.p.karte)}</small><small style="display:block">${esc(postTitle(r.w!.doc))}</small></span><button class="go" data-pcont="${recent.indexOf(r.x)}">続きから</button></div></div>` : ''}<div><h3>使い回しのページ</h3><small>予約案内やキャンペーンの画像。4 ページ目から、この順に入ります。この端末だけに置きます</small></div>
        <div class="fixed">${f.map((x, i) => `<span><img data-fx="${esc(x.src)}" alt="${i + 4} ページ目"><small>${i + 4}</small><button class="ic" data-undo="${esc(x.src)}" aria-label="${i + 4} ページ目を外す">${icon('close', 16)}</button></span>`).join('')}${f.length < MAX_FIXED ? `<label class="add">${icon('plus', 20)}<small>画像を足す</small><input type="file" accept="image/*" multiple data-fix></label>` : ''}</div>
        <div><h3>宣材</h3><small>押した 1 枚が、費用のページの右上に入ります。もう一度押すと外れます</small></div>
        <div data-senzai class="sz-box"></div>
        <div class="ch"><button data-man="post">${icon('layers', 18)}写真なしでひな形を開く</button>${blank ? `<button data-pblank>${icon('text', 18)}写真なしの続き（${host.dateLabel(blank.at)}）</button>` : ''}</div>`;
    }
    // 患者の写真を使う作品は、ログインしているときだけ開ける
    const ws = works();
    const kana = (path: string) => recent.find((r) => r.p.path === path)?.p;
    return `${ws.length ? `<div class="hd"><h3>途中の作品</h3><small>新しい ${MAX_WORKS} 件まで、この端末に残します</small></div>
      <div class="rows" style="margin-top:-8px">${ws.map((w, i) => {
        const p = kana(w.path);
        return `<div class="row mwork"><span><b>${p ? esc(p.kana || '—') : '患者なし'}</b>${p ? `　<small class="num" style="display:inline">${esc(p.karte)}</small>` : ''}<small>${esc(workTitle(w.doc))}・${time(w.at)}</small></span>
        <span class="mwork-b"><button class="sub" data-wk="${i}">続きから</button><button class="ic" data-wkx="${i}" aria-label="この途中の作品を消す">${icon('close', 16)}</button></span></div>`;
      }).join('')}</div>` : ''}<div class="hd"><h3>写真なしで始める</h3></div>
      <div class="ch"><button data-man="blank">${icon('plus', 18)}白紙のページ</button><button data-man="template">${icon('layers', 18)}テンプレートから</button><button data-man="cases">${icon('grid', 18)}複数症例を並べる</button></div>`;
  };
  const works = () => listWorks().filter((w) => !w.path || (logged && !noRoot));
  const last = (r: Recent) => (m === 'assistant' ? r.lastA : m === 'moriya' ? r.last : '') ?? '';
  const row = (r: Recent, i: number) => {
    const d = m === 'post' ? loadPost(r.p.path) : null;
    const w = d ? { at: d.at, text: '途中の投稿' } : m === 'manual' || m === 'save' || m === 'post' ? null : workOf(r.p);
    return `<div class="row"><button data-recent="${i}"><b>${esc(r.p.kana || '—')}</b>　<small class="num" style="display:inline">${esc(r.p.karte)}</small>
        <small>${esc([dbx.clinicLabel(r.p.clinic), r.p.doctor, r.p.procedures.replace(/_/g, '・')].filter(Boolean).join('・'))}</small></button>
      ${w ? `<button class="row-b" data-resume="${i}"><b>続きから</b><small>${host.dateLabel(w.at)}・${esc(w.text)}</small></button>` : `<span>${host.dateLabel(r.at)}<small>${esc(last(r))}</small></span>`}</div>`;
  };
  const local = m === 'save' || m === 'post' ? '' : `<button class="ln s" data-local>${icon('photos', 18)}端末の写真から作る</button>`;
  const stock = host.stockCount();
  const find = !logged
    ? `<div class="srch" style="display:grid;gap:12px;justify-items:start"><h3>患者を探す</h3><span>Dropbox の症例写真フォルダから探します。最初に一度だけログインが必要です</span>
        <button class="${first ? 'sub' : 'go'}" data-login>Dropbox にログイン</button>${local}</div>`
    : noRoot
      ? `<div class="srch" style="display:grid;gap:12px;justify-items:start">${warn(error)}<button class="go" data-relogin>別のアカウントでログインし直す</button>
        <small>いまのアカウントからログアウトして、Dropbox のログイン画面に移ります。会社のアカウントを選んでください</small>${local}</div>`
      : `<div class="srch" style="display:grid;gap:8px"><label class="find">${icon('search', 20)}<input id="q" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" value="${esc(query)}" placeholder="カルテ番号 または 名前" aria-label="カルテ番号 または 名前">
        <button class="ic" data-clear aria-label="入力を消す" style="margin-right:-12px" ${query ? '' : 'hidden'}>${icon('close', 16)}</button></label>
        <small class="flow">患者を選ぶと　${ENT[m][2].join(icon('chev', 12))}</small></div><div class="results"></div>
        <div class="hd"><h3>最近の患者</h3><span style="display:flex;gap:24px;flex-wrap:wrap;justify-content:flex-end">${m === 'moriya' && stock ? `<button class="ln s" data-stock>${icon('grid', 18)}複数症例（${stock} 件）</button>` : ''}${m === 'moriya' ? `<button class="ln s" data-prompt>${icon('text', 18)}依頼文だけ作る</button>` : ''}${local}</span></div>
        <div class="rows" style="margin-top:-8px">${recent.length ? recent.map(row).join('') : '<small>まだありません。開いた患者が、ここに並びます</small>'}</div>`;
  const offPrompt = !logged && m === 'moriya' ? `<button class="ln s" data-prompt>${icon('text', 18)}依頼文だけ作る</button>` : '';

  const root = view('top', () => `<header class="bar"><div class="bar-l" data-logo><img src="${host.base}icons/icon-192.png" alt="" width="28" height="28" style="margin-left:8px;border-radius:6px"><b style="font-size:16px">Aligne</b></div><span></span>
      <div class="bar-r"><small id="who" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${logged ? who : ''}</small>${logged ? `<button class="ic" data-logout aria-label="Dropbox からログアウト">${icon('logout')}</button>` : ''}${feedbackBtn().replace('class="ib"', 'class="ic"')}</div></header>
    <div class="top2"><nav class="ents" aria-label="作り方">${ent('moriya')}${ent('assistant')}${ent('manual')}${postOpen() ? ent('post') : ''}${ent('save')}
      <div class="sets"><button data-set="types">型</button><button data-set="master">術式マスタ</button><button data-set="templates">テンプレート</button><button data-set="logos">ロゴ・素材</button></div></nav>
    <main class="desk ${first ? 'wait' : ''}">${head()}${host.models() === 'loading' ? '<small>顔の解析を準備中です（初回だけ少し時間がかかります）</small>' : ''}${host.models() === 'error' ? warn('解析の準備に失敗しました。ネットにつないで再読み込みしてください。') : ''}${error && !noRoot ? warn(error) : ''}
      ${find}${offPrompt}
      <small class="prv">${icon('lock', 14).replace('<svg', '<svg style="vertical-align:-2px;margin-right:4px"')}写真はこの端末の中だけで処理します。作成済みの保存先は院の Dropbox だけです</small></main></div>`);

  // 院を選ぶまでは、下はキーボードでも触れないようにする
  if (first) root.querySelectorAll<HTMLElement>('.desk > :nth-child(n + 3):not(.prv)').forEach((e) => (e.inert = true));
  on(root, '[data-mode]', (b) => {
    if (b.dataset.mode === entry.mode) return;
    setEntry({ mode: b.dataset.mode as Entry });
    showTop();
    host.app.querySelector<HTMLElement>('.ent.on')?.focus();
  });
  root.querySelector<HTMLElement>('[data-logo]')!.onclick = () => {
    if (!knocked()) return;
    void askKey(() => {
      setEntry({ mode: postOpen() ? 'post' : entry.mode === 'post' ? 'moriya' : entry.mode });
      if (root.isConnected) showTop();
    });
  };
  root.querySelectorAll<HTMLImageElement>('[data-fx]').forEach((i) => void fixedUrl(i.dataset.fx!).then((u) => u && (i.src = u)).catch(() => {}));
  on(root, '[data-undo]', (b) => {
    if (!confirm('このページを外しますか？\n画像はこの端末から消えます。元の画像はそのままです。')) return;
    dropFixed(b.dataset.undo!);
    showTop();
  });
  const sz = root.querySelector<HTMLElement>('[data-senzai]');
  if (sz) void senzaiBox(sz);
  const fix = root.querySelector<HTMLInputElement>('[data-fix]');
  if (fix)
    fix.onchange = async () => {
      const over = fix.files!.length - (MAX_FIXED - fixedPages().length);
      try {
        await addFixed([...fix.files!]);
        if (over > 0) toast(`使い回しのページは ${MAX_FIXED} 枚までです。${over} 枚は入れていません`, { ms: 5000 });
      } catch (e) {
        console.error(e);
        toast('画像を入れられませんでした。端末の空きを確かめて、もう一度選んでください', { error: true, ms: 5000 });
      }
      if (root.isConnected) showTop();
    };
  on(root, '[data-clinic]', (b) => (setEntry({ clinicId: b.dataset.clinic! }), showTop()));
  on(root, '[data-cont]', () => host.go.moriya(recent.find((x) => host.moriyaWork(x.p.path))!.p, true));
  on(root, '[data-pcont]', (b) => void openPatient(recent[Number(b.dataset.pcont)].p, 'post', true));
  on(root, '[data-pblank]', () => {
    const w = loadPost('');
    if (!w) return;
    reset(null, []);
    const o = openWork(w);
    setTalk(o.talk);
    void startManual({ from: 'doc', doc: o.doc }, showTop);
  });
  on(root, '[data-wk]', (b) => {
    const w = works()[Number(b.dataset.wk)];
    if (!w) return;
    const r = recent.find((x) => x.p.path === w.path);
    if (r) return void openPatient(r.p, 'manual', w);
    reset(null, []);
    const o = openWork(w);
    void startManual({ from: 'doc', doc: o.doc }, showTop, { id: w.id, free: true }).then(() => o.miss && toast(`端末から入れた写真 ${o.miss} 枚は残っていません。入れ直してください`, { ms: 6000 }));
  });
  on(root, '[data-wkx]', (b) => {
    const w = works()[Number(b.dataset.wkx)];
    if (!w || !confirm('この途中の作品を消しますか？\n消すと元に戻せません。書き出した画像はそのままです。')) return;
    dropManual(w.id);
    showTop();
  });
  on(root, '[data-man]', (b) => {
    const k = b.dataset.man;
    if (k === 'post') {
      if (loadPost('') && !confirm('写真なしの途中のひな形があります。\n新しく開いて直すと、置き換わります。\n\n新しく開きますか？')) return;
      setTalk(null);
      if (S.patient || S.rounds.length) reset(null, []);
      return void startManual({ from: 'doc', doc: postNow() }, showTop);
    }
    void startManual(k === 'template' ? { from: 'template' } : k === 'cases' ? { from: 'cases', cases: [{}, {}] } : { from: 'blank' }, showTop, { free: true });
  });
  on(root, '[data-recent]', (b) => open(recent[Number(b.dataset.recent)].p));
  on(root, '[data-resume]', (b) => {
    const p = recent[Number(b.dataset.resume)].p;
    if (m === 'post') return void openPatient(p, 'post', true);
    resume(p, workOf(p)!.mode);
  });
  on(root, '[data-local]', () => host.go.local());
  on(root, '[data-prompt]', () => host.go.prompt());
  on(root, '[data-stock]', () => host.go.stock());
  on(root, '[data-set]', (b) => (b.dataset.set === 'types' ? openManage('top') : host.go[b.dataset.set as 'profiles' | 'master' | 'templates' | 'logos']()));
  const login = () => dbx.login().catch((e) => showTop(String(e.message ?? e)));
  on(root, '[data-login]', () => void login());
  on(root, '[data-relogin]', async (b) => {
    b.disabled = true;
    await dbx.logout();
    void login();
  });
  on(root, '[data-logout]', async (b) => {
    if (!confirm('Dropbox からログアウトしますか？\n次にログインするときは、Dropbox のログイン画面で入り直します（別のアカウントも選べます）。')) return;
    b.disabled = true;
    await dbx.logout();
    who = '';
    showTop();
  });
  if (!logged) return;
  dbx
    .account()
    .then((a) => {
      who = `ログイン中：${esc(a.name || a.email || '—')}`;
      const el = root.querySelector('#who');
      if (el) (el.innerHTML = who), el.setAttribute('title', [a.email, a.team].filter(Boolean).join(' · '));
    })
    .catch(() => {});
  if (noRoot) return;
  // 症例写真フォルダが見えないアカウント（個人の Dropbox など）なら、ログインし直しを案内する
  dbx.caseRoot().catch((e) => {
    if ((e as Error).message === dbx.NO_ROOT && root.isConnected) showTop(dbx.NO_ROOT);
  });
  if (!first) bindSearch(root);
}

function bindSearch(root: HTMLElement) {
  const q = root.querySelector<HTMLInputElement>('#q')!;
  const results = root.querySelector<HTMLElement>('.results')!;
  const clear = root.querySelector<HTMLButtonElement>('[data-clear]')!;
  let timer = 0, seq = 0;
  const run = async () => {
    const my = ++seq;
    const text = query.trim();
    results.replaceChildren();
    root.querySelector('.desk')!.classList.toggle('searching', !!text);
    if (!text) return;
    if (/^[0-9０-９]$/.test(text)) return void (results.innerHTML = '<small>カルテ番号は 2 けたから探します</small>');
    results.innerHTML = '<small>検索中です</small>';
    let hits: dbx.Patient[];
    try {
      hits = await dbx.suggestPatients(text);
    } catch (e) {
      if (my === seq && root.isConnected) showTop(String((e as Error).message ?? e));
      return;
    }
    if (my !== seq || !root.isConnected) return;
    if (!hits.length) {
      const where = await dbx.caseRoot().catch(() => '');
      if (my === seq) results.innerHTML = `<span>「${esc(text)}」に当たる症例フォルダは見つかりません</span>${where ? `<small style="display:block">探した場所：${esc(where)}</small>` : ''}`;
      return;
    }
    const dup = new Set(hits.filter((p, i) => hits.findIndex((x) => x.karte === p.karte) !== i).map((p) => p.karte));
    results.innerHTML = `<div class="rows">${hits
      .map((p, i) => `<button class="row" data-hit="${i}"><span><b>${esc(p.kana || '—')}</b>　${num(esc(p.karte))}<small>${esc([p.doctor, p.procedures.replace(/_/g, '・')].filter(Boolean).join('・') || '—')}</small></span>
        <span>${esc(dbx.clinicLabel(p.clinic) || '—')}<small class="${dup.has(p.karte) ? 'warn' : ''}">${dup.has(p.karte) ? '同じ番号があります' : p.fullFace ? '全顔' : '部分'}</small></span></button>`)
      .join('')}</div>`;
    on(results, '[data-hit]', (b) => open(hits[Number(b.dataset.hit)]));
  };
  q.oninput = () => {
    query = q.value;
    clear.hidden = !query;
    clearTimeout(timer);
    timer = window.setTimeout(run, 250);
  };
  clear.onclick = (e) => {
    e.preventDefault();
    query = q.value = '';
    clear.hidden = true;
    clearTimeout(timer);
    void run();
    q.focus();
  };
  void run();
}
