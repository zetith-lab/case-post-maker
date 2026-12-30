/**
 * Aligne — 症例写真から、用途に合った画像を作る院内ツール。
 * ここにあるのは、起動・写真の読み込みと解析・最近の患者・端末の写真から作る画面・ロゴ・術式マスタ。
 * TOP・シンプル・カスタム・ダウンロードの画面は src/assistant と src/manual。
 */
import './style.css';
import './ui/parts.css';
import { analyze, loadModels, rotated, uprightRotation } from './detect';
import { ANGLES, ANGLE_LABEL, SKIP_LABEL, classify, hasBoard, type Angle, type Shot } from './classify';
import { PROGRESS_OPTIONS, type Progress } from './prompt';
import * as dbx from './dropbox';
import { icon } from './icons';
import * as F from './finish';
import * as MS from './master';
import { drop } from './prefetch';
import { pruneImages } from './manual/image-store';
import * as PF from './profile';
import * as AS from './assistant';
import { backBtn as backBtnUi } from './ui/back';
import { feedbackBtn, flushFeedback, openFeedback } from './feedback';

const BASE = import.meta.env.BASE_URL;
const app = document.getElementById('app')!;

// ---------- 状態 ----------
/** 撮影回1回分（Before / 2w / 1M …）の写真 */
interface Round {
  name: string;
  /** 写真に入れる表記（BEFORE / AFTER 1M など） */
  label: string;
  isBefore: boolean;
  shots: Shot[];
}

let rounds: Round[] = [];

dbx.setRootOverride(PF.activeClinic().root);
let progress: Progress = '6M';
let modelsState: 'loading' | 'ready' | 'error' = 'loading';
let screen = 'top';
// 以前の版でこの端末に残った、テンプレートで使っていない画像を消す
void pruneImages();
// 統合前のシンプルの途中保存（患者のフォルダ名を含む）が残っていたら消す。今は開く画面がない
try {
  localStorage.removeItem('aligne-work-v1');
} catch {
  /* 端末の保存が使えないとき */
}

const modelsReady = loadModels(BASE)
  .then(() => {
    modelsState = 'ready';
    if (screen === 'top') showTop();
  })
  .catch((e) => {
    console.error(e);
    modelsState = 'error';
    if (screen === 'top') showTop();
  });

// ---------- 共通 ----------
const h = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = app) => root.querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = app) => [...root.querySelectorAll(sel)] as T[];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const STEPS = ['患者', '目的', '写真', '調整', '仕上げ', '書き出し'];
const prog = (n: number) =>
  `<div class="prog" aria-label="手順 ${n + 1} / ${STEPS.length}：${STEPS[n]}">${STEPS.map(
    (_, i) => `<i class="${i < n ? 'd' : i === n ? 'c' : ''}"></i>`,
  ).join('')}<span>${STEPS[n]}</span></div>`;
const topBar = (left: string, title: string, right = '') =>
  `<header class="top"><div class="top-l">${left}</div><div class="title">${title}</div><div class="top-r">${right}${feedbackBtn()}</div></header>`;
const backBtn = (label = '戻る') => backBtnUi({ label, attrs: 'id="back"' });
const alertBox = (msg: string) => `<p class="alert">${icon('warn', 18)}<span>${esc(msg)}</span></p>`;
/**
 * 画面を切り替える。同じ画面の描き直し（設定を変えたときなど）はスクロール位置を保つ。
 * 戻り値を描き終わったあとに呼ぶと、位置を戻す。
 */
const setScreen = (s: string) => {
  const same = screen === s;
  const y = window.scrollY;
  const side = document.querySelector('.fin-r, .sheet-r')?.scrollTop ?? 0;
  if (s === 'top') drop();
  screen = s;
  app.dataset.screen = s;
  if (!same) window.scrollTo(0, 0);
  return () => {
    if (!same) return;
    window.scrollTo(0, y);
    const r = document.querySelector('.fin-r, .sheet-r');
    if (r) r.scrollTop = side;
  };
};
const tick = () => new Promise((r) => setTimeout(r, 0));
function toast(msg: string, undo?: () => void) {
  document.querySelector('.toastbar')?.remove();
  const t = h(`<div class="toastbar" role="status"><span>${esc(msg)}</span>${undo ? '<button>元に戻す</button>' : ''}</div>`);
  if (undo) $('button', t).onclick = () => (undo(), t.remove());
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}
/** 表記: BEFORE / AFTER 1M など */
function roundLabel(name: string, isBefore: boolean) {
  if (isBefore) return 'BEFORE';
  const n = name.replace(/\s/g, '');
  if (/^justafter$/i.test(n)) return 'JUST AFTER';
  if (n === '(直下)') return 'AFTER';
  return `AFTER ${n.toUpperCase()}`;
}

/** 写真を読み込み、長辺 max px に縮小 */
async function loadPhoto(file: File, max: number, rot: 0 | 90 | 180 | 270 = 0): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('画像を読み込めません'));
      img.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return rot ? rotated(c, rot) : c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** iOS Safari 対策: 画面に置いた input から開く */
let picker: HTMLInputElement | null = null;
function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    picker?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;width:1px;height:1px';
    document.body.append(input);
    picker = input;
    let done = false;
    const finish = (f: File[]) => {
      if (done) return;
      done = true;
      resolve(f);
      setTimeout(() => {
        input.remove();
        if (picker === input) picker = null;
      }, 0);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}

let seq = 0;
/** 写真を解析して撮影回に入れる */
async function analyzeInto(round: Round, files: File[], fetchFull: ((() => Promise<File>) | undefined)[], onEach: () => void) {
  await modelsReady;
  for (const [i, file] of files.entries()) {
    try {
      let photo = await loadPhoto(file, 1600);
      await tick();
      // 写っている顔が横倒し・逆さまなら、まっすぐに起こしてから解析する（撮影データの縦横は問わない）
      const rot = uprightRotation(photo);
      if (rot) photo = rotated(photo, rot);
      const a = analyze(photo);
      const sh: Shot = { id: `s${++seq}`, name: file.name, file, fetchFull: fetchFull[i], photo, rot, a, angle: classify(a) };
      // 記録ボードを持った写真は、最初から「該当なし」にしておく（分類を直す で戻せる）
      sh.skip = hasBoard(sh);
      round.shots.push(sh);
    } catch (e) {
      console.error(file.name, e);
    }
    onEach();
  }
}

function thumb(shot: Shot, size = 120) {
  const c = document.createElement('canvas');
  const k = size / Math.max(shot.photo.width, shot.photo.height);
  c.width = Math.round(shot.photo.width * k);
  c.height = Math.round(shot.photo.height * k);
  c.getContext('2d')!.drawImage(shot.photo, 0, 0, c.width, c.height);
  return c;
}

// ---------- 最近の患者（端末に保存） ----------
const RKEY = 'aligne-recent-v1';
type Recent = AS.Recent;
function loadRecent(): Recent[] {
  try {
    return JSON.parse(localStorage.getItem(RKEY) || '[]');
  } catch {
    return [];
  }
}
function pushRecent(p: dbx.Patient, last?: string, lastA?: string) {
  const list = loadRecent().filter((r) => r.p.path !== p.path);
  const prev = loadRecent().find((r) => r.p.path === p.path);
  list.unshift({ p, at: new Date().toISOString(), last: last ?? prev?.last, lastA: lastA ?? prev?.lastA });
  try {
    localStorage.setItem(RKEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    /* 保存できなくても動く */
  }
}
const dateLabel = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

// =====================================================================
// TOP
// =====================================================================
// 画面は src/assistant/top.ts（3 つの入口・患者の検索・最近の患者）
const showTop = AS.showTop;
AS.init({
  app,
  base: BASE,
  setScreen,
  screen: () => screen,
  models: () => modelsState,
  loadPhoto,
  analyze: analyzeInto,
  roundLabel,
  recent: loadRecent,
  pushRecent: (p, o) => pushRecent(p, o?.last, o?.lastA),
  dateLabel,
  release() {
    rounds = [];
  },
  go: {
    local: () => showLocal(),
    logos: () => showLogos(),
    master: () => showMaster(),
  },
});

// =====================================================================
// 端末の写真から作る
// =====================================================================
let localBusy: { side: 0 | 1; done: number; total: number } | null = null;
function showLocal() {
  setScreen('local');
  if (rounds.length !== 2 || rounds[0].name !== 'Before' || rounds[1].name !== progress) {
    if (!localBusy && rounds.length !== 2) {
      rounds = [
        { name: 'Before', label: 'BEFORE', isBefore: true, shots: [] },
        { name: progress, label: roundLabel(progress, false), isBefore: false, shots: [] },
      ];
    }
  }
  const count = (list: Shot[]) => {
    const by = new Map<Angle, number>();
    for (const s of list) if (!s.skip) by.set(s.angle, (by.get(s.angle) ?? 0) + 1);
    return ANGLES.filter((a) => by.get(a))
      .map((a) => `${ANGLE_LABEL[a]} ${by.get(a)}`)
      .concat(list.some((s) => s.skip) ? [`${SKIP_LABEL} ${list.filter((s) => s.skip).length}`] : [])
      .join('・');
  };
  app.replaceChildren(h(topBar(backBtn('TOP へ'), '端末の写真から作る')), h(prog(0)));
  const lane = (i: 0 | 1, badge: string, title: string) => {
    const r = rounds[i];
    const busy = localBusy?.side === i;
    const el = h(`<section class="card lane">
      <div class="lane-h"><i class="badge">${badge}</i><b>${title}</b>
        <span class="note">${busy ? `解析中… ${localBusy!.done} / ${localBusy!.total} 枚` : r.shots.length ? `${r.shots.length}枚　${count(r.shots) || '—'}` : ''}</span>
        <button class="ib add" data-pick="${i}" aria-label="${title}の写真を選ぶ" ${localBusy ? 'disabled' : ''}>${icon('plus')}</button></div>
      <div class="thumbs"></div></section>`);
    const th = $('.thumbs', el);
    if (!r.shots.length && !busy)
      th.append(h(`<button class="empty" data-pick="${i}" ${localBusy ? 'disabled' : ''}>${icon('photos', 24)}<span>写真を選ぶ（まとめて選べます）</span></button>`));
    r.shots.slice(0, 40).forEach((s) => th.append(thumb(s, 120)));
    return el;
  };
  app.append(lane(0, 'B', '術前'));
  const ab = lane(1, 'A', '術後');
  ab.append(
    h(`<div class="lane-f"><span class="note">経過</span><div class="chips" id="progress">${PROGRESS_OPTIONS.map(
      (o) => `<button class="chip ${o.value === progress ? 'on' : ''}" data-v="${o.value}">${o.label}</button>`,
    ).join('')}</div></div>`),
  );
  app.append(ab);
  const onChip = $('#progress .chip.on');
  if (onChip) $('#progress').scrollLeft = onChip.offsetLeft - 40;
  const ready = rounds[0].shots.length + rounds[1].shots.length > 0 && !localBusy;
  app.append(h(`<div class="foot"><button class="btn" id="go" ${ready ? '' : 'disabled'}>${AS.LOCAL_NEXT[AS.mode()]} ${icon('chev', 18)}</button></div>`));
  $('#back').onclick = () => showTop();
  $$<HTMLButtonElement>('[data-pick]').forEach((b) => {
    b.onclick = async () => {
      const i = Number(b.dataset.pick) as 0 | 1;
      const files = await pickFiles();
      if (!files.length) return;
      localBusy = { side: i, done: 0, total: files.length };
      showLocal();
      await analyzeInto(rounds[i], files, [], () => {
        localBusy!.done++;
        if (screen === 'local') showLocal();
      });
      localBusy = null;
      if (screen === 'local') showLocal();
    };
  });
  $$<HTMLButtonElement>('#progress .chip').forEach((b) => {
    b.onclick = () => {
      progress = b.dataset.v as Progress;
      rounds[1].name = progress;
      rounds[1].label = roundLabel(progress, false);
      $$('#progress .chip').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
  $('#go').onclick = () => AS.openLocal(rounds, showLocal);
}

// =====================================================================
// ロゴ・素材
// =====================================================================
/** 端末の画像（PNG/SVG）を選んでロゴに加える。加えたロゴを返す */
function pickLogoFile(): Promise<F.LogoShape | null> {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/png,image/svg+xml,image/*';
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return res(null);
      const name = window.prompt('ロゴの名前', f.name.replace(/\.[^.]+$/, ''));
      if (name === null) return res(null);
      const tint = confirm('単色のロゴですか？\nOK：仕上げで色を変えて使う\nキャンセル：色はそのまま使う');
      try {
        const s = await F.addUserLogo(f, name.trim(), tint);
        if (!s) alert('この端末に保存できませんでした（保存できる量の上限）。使わないロゴを消してから試してください。');
        res(s);
      } catch (e) {
        alert((e as Error).message || '画像を読めませんでした');
        res(null);
      }
    };
    inp.click();
  });
}
async function showLogos() {
  setScreen('logos');
  app.replaceChildren(h(topBar(backBtn('TOP へ'), 'ロゴ・素材')));
  $('#back').onclick = () => showTop();
  const ok = await Promise.all(F.LOGO_SHAPES.map((s) => F.loadLogo(BASE, s.id)));
  const grid = h(`<div class="logogrid"></div>`);
  F.LOGO_SHAPES.forEach((s, i) => {
    const img = ok[i];
    const c = h(`<div class="card logoc ${img ? '' : 'off'}"><span class="lg"></span><b>${esc(s.label)}</b><small>${img ? (s.tint ? '色を変えて使えます' : '色はそのまま') : 'まだ入っていません'}</small>${s.data ? `<button class="chip sm" data-rmlogo="${s.id}">${icon('trash', 12)}消す</button>` : ''}</div>`);
    const rm = c.querySelector<HTMLButtonElement>('[data-rmlogo]');
    if (rm) rm.onclick = () => confirm(`ロゴ「${s.label}」を消しますか？`) && (F.removeUserLogo(s.id), showLogos());
    if (img) {
      const im = img.cloneNode() as HTMLImageElement;
      $('.lg', c).append(im);
    }
    grid.append(c);
  });
  app.append(grid);
  app.append(h(`<button class="btn ghost" id="addlogo">${icon('plus', 18)}ロゴを追加（PNG / SVG）</button>`));
  $('#addlogo').onclick = async () => (await pickLogoFile()) && showLogos();
  app.append(h(`<p class="note">追加したロゴは、この端末にだけ保存されます。仕上げ・カスタムのロゴ選びに出ます。</p>`));
  app.append(
    h(`<p class="note">ロゴはアプリに入れて使います（毎回の読み込みは不要）。形ごとに1点入っていれば、色は仕上げ画面で自由に変えられます。ロゴを差し替えるときはアプリを更新します。</p>`),
  );
}

// =====================================================================
// 術式マスタ
// =====================================================================

/** 症例フォルダを調べた結果（アプリを開いている間だけ覚える。表を直したら調べ直さずに数え直す） */
let scan: { patients: dbx.Patient[]; at: number } | null = null;
let scanning = false;
let scanDoctor = '';

/** 術式マスタ画面の「マスタにない略称」 */
function missingSection(m: MS.Master) {
  const box = h(`<div class="missing"><h2 class="sect">マスタにない略称</h2></div>`);
  if (!scan) {
    box.append(
      h(`<section class="card"><p class="note">症例写真フォルダの患者フォルダ名を全部調べて、この表にない略称を多い順に並べます。読むのはフォルダ名だけで、写真はダウンロードしません。患者が多いと数分かかります。</p>
        <button class="btn" id="scan" ${scanning ? 'disabled' : ''}>${icon('search', 18)}<span>${scanning ? '調べています…' : '症例フォルダを調べる'}</span></button></section>`),
    );
    $('#scan', box).onclick = async () => {
      if (!dbx.isLoggedIn()) return alert('Dropbox にログインしてください。');
      scanning = true;
      const b = $('#scan', box) as HTMLButtonElement;
      b.disabled = true;
      try {
        const patients = await dbx.scanPatients((f, p) => {
          $('span', b).textContent = `調べています…（フォルダ ${f}・患者 ${p}）`;
        });
        scan = { patients, at: Date.now() };
      } catch (e) {
        alert(`調べられませんでした: ${String((e as Error).message ?? e)}`);
      } finally {
        scanning = false;
      }
      if (screen === 'master') showMaster();
    };
    return box;
  }
  const doctors = [...new Set(scan.patients.map((p) => p.doctor || '—'))].sort((a, b) => a.localeCompare(b, 'ja'));
  if (scanDoctor && !doctors.includes(scanDoctor)) scanDoctor = '';
  const pts = scanDoctor ? scan.patients.filter((p) => (p.doctor || '—') === scanDoctor) : scan.patients;
  const miss = MS.missingAliases(pts, m);
  const covered = pts.filter((p) => MS.matchProcedures(p.procedures, m).every((x) => x.row)).length;
  const time = new Date(scan.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  box.append(
    h(`<p class="note">${time} に患者 ${scan.patients.length} 件を調べました。${scanDoctor ? `${esc(scanDoctor)}先生の ${pts.length} 件のうち、` : ''}術式がすべて表にある患者は ${covered} 件、表にない略称は ${miss.length} 種類です。</p>`),
  );
  if (doctors.length > 1) {
    const chips = h(`<div class="chips wrap" id="mdoc"></div>`);
    for (const d of ['', ...doctors]) {
      const c = h(`<button class="chip ${d === scanDoctor ? 'on' : ''}">${d ? esc(d) : '全員'}</button>`);
      c.onclick = () => {
        scanDoctor = d;
        showMaster();
      };
      chips.append(c);
    }
    box.append(chips);
  }
  if (!miss.length) box.append(h(`<section class="card"><p>表にない略称はありません。</p></section>`));
  else {
    const list = h(`<ul class="card mmiss"></ul>`);
    for (const x of miss) {
      const by = Object.entries(x.doctors)
        .sort((a, b) => b[1] - a[1])
        .map(([d, n]) => `${esc(d)} ${n}`)
        .join('・');
      list.append(h(`<li><b class="mono">${esc(x.token)}</b><span>${x.count} 件</span>${!scanDoctor && doctors.length > 1 ? `<small>${by}</small>` : ''}</li>`));
    }
    box.append(list);
  }
  box.append(
    h(`<div class="foot row2">
      <button class="btn" id="mcopy" ${miss.length ? '' : 'disabled'}>${icon('copy', 18)}<span>一覧をコピー</span></button>
      <button class="btn ghost" id="rescan">${icon('refresh', 18)}<span>調べ直す</span></button></div>`),
    h(`<p class="note">コピーした一覧は「略称」と「件数」の2列です。Excel の「フォルダ名の表記」の列に貼り、正式名・価格などを書き足してください。表記ゆれ（同じ術式の別の書き方）は、同じ行の「フォルダ名の表記」に「／」で並べると、まとめて当たります。</p>`),
  );
  $('#mcopy', box).onclick = async () => {
    try {
      await navigator.clipboard.writeText(miss.map((x) => `${x.token}\t${x.count}`).join('\n'));
      toast(`${miss.length} 件をコピーしました`);
    } catch {
      alert('コピーできませんでした。');
    }
  };
  $('#rescan', box).onclick = () => {
    scan = null;
    showMaster();
    ($('#scan') as HTMLButtonElement | null)?.click();
  };
  return box;
}

function showMaster() {
  setScreen('master');
  const m = MS.master();
  const err = MS.masterError();
  app.replaceChildren(h(topBar(backBtn('TOP へ'), '術式マスタ', `<button class="ib" id="reload" aria-label="Dropbox から読み直す">${icon('refresh')}</button>`)));
  $('#back').onclick = () => showTop();
  if (err) app.append(h(alertBox(err + (m ? '。前回読み込んだ内容を表示しています。' : ''))));
  app.append(
    h(`<p class="note">フォルダ名の略称（鼻フル(肋) など）を、投稿での正式名・価格・リスク文に置き換える表です。Dropbox の <b>症例写真/${MS.MASTER_DIR}/${MS.MASTER_FILE}</b> を運用担当が Excel で直し、アプリは開くたびに読み込みます。</p>`),
  );
  if (!m) {
    app.append(h(`<section class="card"><p>まだ読み込んでいません。${dbx.isLoggedIn() ? '右上のボタンで Dropbox から読み込みます。' : 'Dropbox にログインすると読み込めます。'}</p></section>`));
  } else {
    app.append(
      h(`<p class="note">${m.rows.length} 件・${dateLabel(m.loadedAt)} ${new Date(m.loadedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} に ${m.from.startsWith('/') ? 'Dropbox' : '端末のファイル'}から読み込み</p>`),
    );
    const list = h(`<div class="mlist"></div>`);
    for (const r of m.rows)
      list.append(
        h(`<section class="card mrow">
          <div class="rowx"><b>${esc(r.name)}</b></div>
          <small class="mono">${r.aliases.map(esc).join('／')}</small>
          ${r.subtitle ? `<small>サブタイトル：${esc(r.subtitle)}</small>` : ''}
          <small>費用：${esc(r.price || '—')}</small>
          <small>リスク：${esc(r.risk || '—')}</small>
          <small>ダウンタイム：${esc(r.downtime || '—')}</small></section>`),
      );
    app.append(list);
    app.append(missingSection(m));
  }
  app.append(
    h(`<div class="foot"><button class="btn ghost" id="file">${icon('folder', 18)}<span>端末の Excel から読み込む</span></button></div>`),
  );
  $('#reload').onclick = async () => {
    if (!dbx.isLoggedIn()) return alert('Dropbox にログインしてください。');
    $('#reload').classList.add('spin');
    await MS.loadMaster(true);
    showMaster();
  };
  $('#file').onclick = () => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    i.onchange = async () => {
      const f = i.files?.[0];
      if (!f) return;
      try {
        MS.setMaster(MS.fromBytes(new Uint8Array(await f.arrayBuffer()), f.name));
        toast(`${f.name} を読み込みました`);
      } catch (e) {
        alert(`読み込めませんでした: ${String((e as Error).message ?? e)}`);
      }
      showMaster();
    };
    i.click();
  };
}

// Dropbox のログインから戻ってきたとき
dbx
  .handleRedirect()
  .then(() => showTop())
  .catch((e) => showTop(String(e.message ?? e)));

// ご意見ボタン（どの画面の見出しにもある）
document.addEventListener('click', (e) => {
  if ((e.target as Element).closest?.('[data-fb]')) openFeedback(screen, toast);
});
void flushFeedback();
addEventListener('online', () => void flushFeedback());
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(BASE + 'sw.js').catch(console.error);
}

// 開発時のテスト用: 端末の写真の代わりにファイルを渡して読み込む
if (import.meta.env.DEV) {
  (window as unknown as { __cp: unknown }).__cp = {
    async local(before: File[], after: File[]) {
      showLocal();
      await analyzeInto(rounds[0], before, [], () => {});
      await analyzeInto(rounds[1], after, [], () => {});
      showLocal();
    },
    state: () => ({ rounds }),
    /** ② を、描いた顔（faces）か渡した写真で開く */
    async assistant(list?: { name: string; files: File[] }[]) {
      const { fakeRound } = await import('./assistant/sample-face');
      const src: { name: string; files?: File[] }[] = list ?? [{ name: 'Before' }, { name: '1M' }];
      rounds = src.map((r) => ({ name: r.name, label: roundLabel(r.name, /^before$/i.test(r.name)), isBefore: /^before$/i.test(r.name), shots: [] }));
      for (const [i, r] of src.entries())
        if (r.files) await analyzeInto(rounds[i], r.files, [], () => {});
        else rounds[i].shots.push(...fakeRound(`dev-${i}`, i ? { skin: [222, 178, 154], nose: 0, seed: 29 } : { skin: [178, 134, 112], nose: 0.2, seed: 11 }));
      AS.openLocal(rounds, showLocal);
    },
    as: () => AS.state,
    top: () => showTop(),
    /** 画面の確認用：戻るボタンの位置をそろえて見るため */
    screens: { local: () => showLocal() },
  };
}
