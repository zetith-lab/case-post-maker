/**
 * Aligne — 症例写真から、用途に合った画像を作る院内ツール。
 * 流れ: TOP（患者を探す）→ 撮影回 → 目的 → 写真の提案（経過シートは設定）→ 調整 → 仕上げ → 書き出し。
 * 書き出しのあとは、同じ患者のまま「目的」に戻って続けて作れる。
 */
import './style.css';
import { analyze, loadModels, rotated, uprightRotation } from './detect';
import { ANGLES, ANGLE_LABEL, SKIP_LABEL, boardPenalty, classify, framePenalty, hasBoard, makePairs, poseDistance, shotLabel, wholeFace, type Angle, type Shot } from './classify';
import { PART_LABEL, newSide, type Layout, type PairState, type Part, type Side } from './render';
import { PROGRESS_OPTIONS, buildPrompt, progressText, type Progress, type PromptInput } from './prompt';
import { loadSettings, saveSettings } from './settings';
import * as dbx from './dropbox';
import { sendButton, skeleton, toast as notice } from './ui/motion';
import { openEditor } from './editor';
import { icon } from './icons';
import * as F from './finish';
import * as MS from './master';
import * as RS from './resume';
import { drop, inTurn, loadFull, want as fetchAhead } from './prefetch';
import { pruneImages } from './manual/image-store';
import * as PF from './profile';
import * as AS from './assistant';
import { backBtn as backBtnUi } from './ui/back';
import { feedbackBtn, flushFeedback, openFeedback } from './feedback';

const BASE = import.meta.env.BASE_URL;
const app = document.getElementById('app')!;
const settings = loadSettings();

// ---------- 状態 ----------
/** 撮影回1回分（Before / 2w / 1M …）の写真 */
interface Round {
  name: string;
  /** 写真に入れる表記（BEFORE / AFTER 1M など） */
  label: string;
  isBefore: boolean;
  shots: Shot[];
}
/** 比較ペアの候補。zoom は2段組み（全体＋アップ）の下段で、上段とは別に調整できる */
type PairItem = PairState & { use: boolean; layout: Layout; zoom?: PairState | null };
interface SingleItem {
  side: Side;
  angle: Angle;
  round: number;
}
interface Sheet {
  angle: Angle;
  picks: { round: number; side: Side }[];
  cols: number;
  rows: number;
  showLabels: boolean;
  labels: string[];
}

let rounds: Round[] = [];
/** 読み込んだ Dropbox の撮影回（フォルダ名）。端末の写真から作っているときは空 */
let roundSessions: string[] = [];
let patient: dbx.Patient | null = null;
let kind: F.MakeKind = 'pair';
let pairs: PairItem[] = [];
let afterIdx = -1;
let singles: SingleItem[] = [];
let sheet: Sheet | null = null;
let sheetSel = 0;
let templates = F.loadTemplates();
let fin: F.FinishSettings = F.cloneFinish(F.DEFAULT_FINISH);
let finFrom: F.Template | null = null;
let blurOn = false;

// ---------- 目的（何に使う画像か）。目的ごとに、作るものと仕上げで出す道具を絞る ----------
type Purpose = 'post' | 'part' | 'stack' | 'sheet' | 'reel' | 'campaign' | 'multi' | 'single';
interface PurposeDef {
  id: Purpose;
  label: string;
  sub: string;
  kind: F.MakeKind;
  /** 仕上げで出す道具（FIN_TABS の id） */
  tabs: string[];
  /** そのうち普段使わない道具（「ほかの道具」に折りたたむ） */
  rare?: string[];
}
const PURPOSES: PurposeDef[] = [
  { id: 'post', label: '投稿の比較ペア', sub: '術前・術後を左右か上下に', kind: 'pair', tabs: ['size', 'label', 'divider', 'logo', 'heading', 'tags', 'bg'], rare: ['divider', 'logo', 'heading', 'tags'] },
  { id: 'part', label: '部位アップ', sub: '目元・口元・鼻・顎下に寄る', kind: 'pair', tabs: ['size', 'label', 'divider', 'logo', 'bg'], rare: ['divider', 'logo'] },
  { id: 'stack', label: '2段組み', sub: '全体＋アップ、または2つの向き', kind: 'stack', tabs: ['size', 'label', 'divider', 'logo', 'heading', 'tags', 'bg'], rare: ['divider', 'logo', 'heading', 'tags'] },
  { id: 'sheet', label: '経過シート', sub: '撮影回ごとの写真を並べる', kind: 'sheet', tabs: ['size', 'label', 'border', 'logo', 'band', 'text', 'bg'] },
  { id: 'reel', label: 'リール表紙・ストーリーズ', sub: '9:16。見出し・医師・小さい比較', kind: 'reel', tabs: ['size', 'label', 'heading', 'doctor', 'logo', 'bg'] },
  { id: 'campaign', label: 'キャンペーン小窓', sub: '大きさをそろえて1枚ずつ', kind: 'singles', tabs: ['size', 'label', 'border', 'bg'] },
  { id: 'multi', label: '複数症例を1枚', sub: 'ストックした症例を2〜4件並べる', kind: 'multi', tabs: ['size', 'heading', 'divider', 'logo', 'tags', 'bg'] },
  { id: 'single', label: '単体', sub: '術前だけ・術後だけ・好きな1枚', kind: 'single', tabs: ['size', 'label', 'border', 'logo', 'text', 'bg'] },
];
const purposeDef = (id: Purpose) => PURPOSES.find((x) => x.id === id)!;
let purpose: Purpose = 'post';
/** 部位アップ・2段組みの下段で寄る部位 */
let partSel: Part = 'eyes';
/** 2段組み: zoom = 全体＋アップ / angles = 2つの向きを上下に */
let stackMode: 'zoom' | 'angles' = 'zoom';
/** 仕上げで、目的に関係ない道具も出す */
let allTools = false;
/** 仕上げの折りたたみを開いているか（描き直しても閉じない） */
let labelMore = false;
let rareOpen = false;
/**
 * 複数症例のストック（アプリを開いている間だけ。写真は端末に保存しない）。
 * 書き出し画面の「ストックに入れる」で、仕上げた比較ペアの写真部分を入れる
 */
let stock: F.StockEntry[] = [];
let stockSel: string[] = [];
let multiCols = 2;
/** 医師の宣材写真（仕上げの前に読み込む） */
let docImg: HTMLImageElement | null = null;
dbx.setRootOverride(PF.activeClinic().root);
let made: { kind: F.MakeKind; desc: string; at: string }[] = [];
let progress: Progress = '6M';
let modelsState: 'loading' | 'ready' | 'error' = 'loading';
const prompt: PromptInput = {
  procedures: '',
  progress: progressText(progress),
  sex: '女性',
  scope: '部分モニター',
  revision: false,
  concern: '',
  comment: '',
  english: false,
};
/** 依頼文の内容がどの患者のものか（患者フォルダの場所）。患者を選ばずに書いたときは null */
let promptOf: string | null = null;
/** 自由に書いた時期ラベル（元の表記 BEFORE・AFTER 6M → 書いた文字）。この患者の作業にだけ残し、テンプレートには入れない */
let ownWords: Record<string, string> = {};
/** 目的・部位・術後の時期ごとの、選んだ写真と調整。目的の画面に戻っても、ほかの目的を見ても消えないように覚える（この患者を開いている間だけ） */
interface Kept {
  pairs: PairItem[];
  singles: SingleItem[];
  sheet: Sheet | null;
  sheetSel: number;
  /** 覚えたときの写真の並びと分類。変わっていたら選び直す */
  shots: string;
}
const kept = new Map<string, Kept>();
/** 目的ごとの仕上げ（サイズ・見出しなど） */
const finKept = new Map<Purpose, { fin: F.FinishSettings; from: F.Template | null; clinic: string }>();
/** 今の pairs・singles・sheet が、どの目的・時期のものか */
let built: string | null = null;
/** それを組んだときの写真の並びと分類 */
let builtShots = '';
/** 写真に入れる時期ラベル。自由に書いた文字があればそれ、なければ選んだ言葉づかい */
const wordFor = (label: string) => ownWords[label] ?? F.wordOf(fin.labelWord, label);
/** 前の患者の作業（比較写真・経過シート）を空にする。依頼文も、同じ患者（to）のものでなければ空にする */
function clearWork(to: string | null) {
  pairs = [];
  singles = [];
  sheet = null;
  sheetSel = 0;
  afterIdx = -1;
  finIdx = 0;
  ownWords = {};
  built = null;
  kept.clear();
  finKept.clear();
  if (promptOf !== to) Object.assign(prompt, { procedures: '', sex: '女性', scope: '部分モニター', revision: false, concern: '', comment: '' } satisfies Partial<PromptInput>);
  promptOf = to;
}
let screen = 'top';
// 以前の版でこの端末に残った、テンプレートで使っていない画像を消す
void pruneImages();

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
  queueSave();
  if (!same) window.scrollTo(0, 0);
  return () => {
    if (!same) return;
    window.scrollTo(0, y);
    const r = document.querySelector('.fin-r, .sheet-r');
    if (r) r.scrollTop = side;
  };
};
const base = (): F.Base => {
  const d = PF.activeDoctor();
  return {
    blurOn,
    blurStrength: settings.blurStrength,
    blurSize: settings.blurSize,
    colorMatch: settings.colorMatch,
    doctor: d ? { img: docImg, name: d.name, title: d.title } : null,
    words: ownWords,
  };
};
/** 院の設定（表記の言葉・形・ロゴの位置）を仕上げに当てる */
function applyClinic(f: F.FinishSettings) {
  const c = PF.activeClinic();
  if (c.labelWord) f.labelWord = c.labelWord;
  if (c.labelShape) f.label.shape = c.labelShape;
  if (c.logoPlace) f.logo.place = c.logoPlace;
}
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
const shortLabel = (r: Round) => (r.isBefore ? 'BEFORE' : r.label.replace(/^AFTER /, ''));
/** 分類が「該当なし」でない写真（自動で選ぶ候補） */
const usable = (list: Shot[]) => list.filter((s) => !s.skip);
const beforeIdx = () => Math.max(0, rounds.findIndex((r) => r.isBefore && r.shots.length));
const afterRounds = () => rounds.map((r, i) => ({ r, i })).filter((x) => !x.r.isBefore && x.r.shots.length);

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
// ---------- 作業の続き（最近の患者の分だけ端末に保存。写真は保存せず、再開時に Dropbox から読み直す） ----------
const WORK_SCREENS = new Set(['make', 'suggest', 'single', 'sheet', 'finish', 'edit', 'export']);
const WORK_LABEL: Record<string, string> = { make: '目的', suggest: '写真の選択', single: '写真の選択', sheet: '写真の選択', finish: '仕上げ' };
/** 再開する画面（調整・書き出しの画面にいるときは、その前の画面） */
let workScreen = 'make';
let saveTimer = 0;
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 400);
}
function saveNow() {
  clearTimeout(saveTimer);
  // 依頼文の画面でも残す（書いた悩み・ひとことが、別の患者を開いても消えないように）。再開する画面は変えない
  if (!patient || !roundSessions.length || !(WORK_SCREENS.has(screen) || screen === 'prompt')) return;
  if (screen !== 'edit' && screen !== 'export' && screen !== 'prompt') workScreen = screen;
  const ref = (sh: Shot): RS.ShotRef => ({ round: rounds.findIndex((r) => r.shots.includes(sh)), name: sh.name });
  const side = (x: Side): RS.SideRec => ({ shot: ref(x.shot), adj: x.adj, blurs: x.blurs });
  RS.saveWork(
    {
      path: patient.path,
      screen: workScreen,
      sessions: roundSessions,
      kind,
      afterIdx,
      progress,
      blurOn,
      fin,
      finFrom: finFrom?.id ?? null,
      finIdx,
      prompt: { ...prompt },
      made,
      pairs: pairs.map((x) => ({
        angle: x.angle,
        use: x.use,
        layout: x.layout,
        before: side(x.before),
        after: side(x.after),
        part: x.part ?? null,
        zoom: x.zoom ? { before: side(x.zoom.before), after: side(x.zoom.after), part: x.zoom.part ?? null } : null,
      })),
      purpose,
      partSel,
      stackMode,
      singles: singles.map((x) => ({ side: side(x.side), angle: x.angle, round: x.round })),
      sheet: sheet ? { ...sheet, picks: sheet.picks.map((x) => ({ round: x.round, side: side(x.side) })) } : null,
      sheetSel,
      ownWords,
      built,
    },
    loadRecent().map((r) => r.p.path),
  );
}
// 仕上げの細かい操作（スライダーなど）も残るように、操作のたびに保存する。アプリを閉じるときにも保存する
for (const ev of ['input', 'change', 'click', 'pointerup']) document.addEventListener(ev, queueSave, true);
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveNow());

/** 保存した作業を、読み直した写真に当てはめる。見つからなかった写真の数を返す */
function applyWork(w: RS.Work): number {
  let miss = 0;
  const side = (x: RS.SideRec): Side | null => {
    const sh = rounds[x.shot.round]?.shots.find((s) => s.name === x.shot.name);
    if (!sh) return miss++, null;
    return { shot: sh, adj: x.adj, blurs: x.blurs };
  };
  kind = w.kind;
  afterIdx = rounds[w.afterIdx] && !rounds[w.afterIdx].isBefore ? w.afterIdx : -1;
  progress = w.progress;
  blurOn = w.blurOn;
  fin = F.normalizeFinish(w.fin);
  finFrom = templates.find((t) => t.id === w.finFrom) ?? null;
  finIdx = w.finIdx;
  Object.assign(prompt, w.prompt);
  made = w.made;
  purpose = (w.purpose as Purpose) ?? PURPOSES.find((x) => x.kind === w.kind)?.id ?? 'post';
  if (purpose === 'multi') purpose = 'post'; // ストックは保存しないので、複数症例は続きから始めない
  kind = purposeDef(purpose).kind;
  makeSel = purpose;
  partSel = w.partSel ?? partSel;
  stackMode = w.stackMode ?? stackMode;
  ownWords = { ...w.ownWords };
  pairs = w.pairs.flatMap((x) => {
    const b = side(x.before), a = side(x.after);
    if (!b || !a) return [];
    const zb = x.zoom && side(x.zoom.before), za = x.zoom && side(x.zoom.after);
    const zoom = x.zoom && zb && za ? { angle: x.angle, before: zb, after: za, part: x.zoom.part } : null;
    return [{ angle: x.angle, use: x.use, layout: x.layout, before: b, after: a, part: x.part ?? null, zoom }];
  });
  singles = w.singles.flatMap((x) => {
    const sd = side(x.side);
    return sd ? [{ side: sd, angle: x.angle, round: x.round }] : [];
  });
  sheet = w.sheet
    ? {
        ...w.sheet,
        picks: w.sheet.picks.flatMap((x) => {
          const sd = side(x.side);
          return sd ? [{ round: x.round, side: sd }] : [];
        }),
      }
    : null;
  if (sheet && sheet.labels.length !== sheet.picks.length) sheet.labels = defaultLabels(sheet.picks);
  sheetSel = w.sheetSel;
  built = w.built ?? (w.screen === 'make' ? null : makeKey());
  builtShots = shotsKey();
  return miss;
}
function resumeWork(w: RS.Work) {
  const miss = applyWork(w);
  workScreen = w.screen;
  const has = kind === 'single' ? singles.length > 0 : kind === 'sheet' ? !!sheet?.picks.length : pairs.length > 0;
  if (!has || w.screen === 'make') showMake();
  else if (w.screen === 'finish') void showFinish();
  else if (kind === 'single') showSingle();
  else if (kind === 'sheet') showSheet();
  else showSuggest();
  if (miss) toast(`見つからない写真が ${miss} 枚ありました（Dropbox で移動・改名された可能性）。その分は選び直してください`);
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
  moriyaWork(path) {
    const w = RS.loadWork(path);
    if (!w) return null;
    const p = PURPOSES.find((x) => x.id === w.purpose);
    const open = patient?.path === path && rounds.length > 0;
    return {
      at: w.at,
      text: `${p?.label ?? F.MAKE_LABEL[w.kind]}・${WORK_LABEL[w.screen] ?? ''}まで（${w.sessions.join('・')}）`,
      art: open && kind === 'pair' ? pairs.slice(0, 6).map((x) => ({ label: ANGLE_LABEL[x.angle].replace(/（.*/, ''), canvas: duo(x), use: x.use })) : [],
    };
  },
  stockCount: () => stock.length,
  release() {
    patient = null;
    roundSessions = [];
    rounds = [];
    clearWork(null);
  },
  go: {
    top: () => showTop(),
    moriya: (p, resume) => void showPatient(p, resume),
    local: () => showLocal(),
    profiles: () => showProfiles(),
    templates: () => showTemplates(),
    logos: () => showLogos(),
    master: () => showMaster(),
    prompt: () => showPrompt(),
    stock() {
      makeSel = 'multi';
      purpose = 'multi';
      kind = 'multi';
      const tp = F.defaultTemplate(templates, 'multi');
      fin = F.cloneFinish(tp.settings);
      finFrom = tp;
      applyClinic(fin);
      startMake('multi');
    },
  },
});
/** TOP の「途中の症例投稿」に出す小さな絵（前後を並べたもの） */
function duo(x: PairItem) {
  const c = document.createElement('canvas');
  [c.width, c.height] = [240, 160];
  const g = c.getContext('2d')!;
  for (const [i, sh] of [x.before.shot, x.after.shot].entries()) {
    const k = Math.max(120 / sh.photo.width, 160 / sh.photo.height);
    g.save();
    g.beginPath();
    g.rect(i * 120, 0, 120, 160);
    g.clip();
    g.drawImage(sh.photo, i * 120 + (120 - sh.photo.width * k) / 2, (160 - sh.photo.height * k) * 0.4, sh.photo.width * k, sh.photo.height * k);
    g.restore();
  }
  return c;
}

// =====================================================================
// 患者・撮影回
// =====================================================================
/** 撮影回の名前（loadRounds で rounds に付ける名前と同じ。作成済みのフォルダ名にも使う） */
const roundKey = (s: dbx.Session) => (dbx.isBefore(s) ? 'Before' : s.name);
/** 2026-12-16 → 12/16（今年でなければ年も出す） */
const createdDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${y === new Date().getFullYear() ? '' : `${y}/`}${m}/${d}`;
};
/** resume：TOP の「続きから」。前回の撮影回がそろっていれば、そのまま読み込む */
let visit = 0;
async function showPatient(p: dbx.Patient, resume = false) {
  // 一覧を待っている間に別の患者を開いたら、あとから届いた前の患者の一覧は使わない
  const mine = ++visit;
  const left = () => mine !== visit || screen !== 'patient';
  setScreen('patient');
  // フォルダの院・医師から、院・医師の設定を選び直す
  PF.pickFor(p.clinic, p.doctor);
  dbx.setRootOverride(PF.activeClinic().root);
  app.replaceChildren(
    h(topBar(backBtn('TOP へ'), esc(p.kana || p.karte))),
    h(prog(0)),
    h(`<section class="card pinfo"><span class="mono kno">${esc(p.karte)}</span><span class="cl">${esc(dbx.clinicLabel(p.clinic) || '—')}</span>
      <span>${esc(p.doctor || '—')}${p.fullFace ? '・全顔' : '・部分'}</span><small>${esc(p.procedures || '—')}</small></section>`),
    h(`<p class="note busy" id="st">フォルダを確認中…</p>`),
  );
  $('#back').onclick = () => showTop();
  let list: dbx.Session[];
  try {
    list = await dbx.sessions(p);
  } catch (e) {
    if (!left()) $('#st').replaceWith(h(alertBox(String((e as Error).message ?? e))));
    return;
  }
  if (left()) return;
  if (!list.length) {
    $('#st').textContent = '写真がありません。';
    return;
  }
  $('#st').remove();
  // 最初は Before と最新の術後を選んでおく
  const on = new Set<number>();
  const bi = list.findIndex(dbx.isBefore);
  on.add(bi >= 0 ? bi : 0);
  on.add(list.length - 1);
  const saved = RS.loadWork(p.path);
  if (saved) {
    const sel = saved.sessions.map((n) => list.find((s) => s.name === n));
    const t = new Date(saved.at);
    const when = `${dateLabel(saved.at)} ${t.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
    const card = h(`<section class="card resume"><div><b>前回の続き</b>
      <small>${when}・${F.MAKE_LABEL[saved.kind]}・${WORK_LABEL[saved.screen] ?? ''}まで（${saved.sessions.map((n) => esc(n)).join('・')}）</small></div>
      ${sel.every(Boolean) ? `<div class="row2"><button class="btn" id="resume">続きから</button><button class="btn ghost" id="fresh">最初から</button></div>` : `<p class="note">前回の撮影回のフォルダが見つからないため、続きから開けません。</p>`}</section>`);
    app.append(card);
    const rb = $('#resume', card);
    if (rb) rb.onclick = () => loadRounds(p, sel as dbx.Session[], saved);
    if (rb && resume) void loadRounds(p, sel as dbx.Session[], saved);
    const fb = $('#fresh', card);
    if (fb)
      fb.onclick = () => {
        RS.dropWork(p.path);
        card.remove();
      };
  }
  app.append(h(`<h2 class="sect">撮影回</h2>`));
  const box = h(`<section class="list sess"></section>`);
  list.forEach((s, i) => {
    const row = h(`<button class="sessrow" aria-pressed="${on.has(i)}"><span class="ck">${icon('check', 14)}</span>
      <span class="sess-t"><b>${esc(dbx.isBefore(s) ? 'Before' : s.name)}</b><small>${s.files.length}枚</small></span>
      <span class="made-slot" style="margin-left:auto;display:grid;gap:2px;min-width:96px;text-align:right">${skeleton(1, 20)}</span></button>`);
    row.onclick = () => {
      on.has(i) ? on.delete(i) : on.add(i);
      row.setAttribute('aria-pressed', String(on.has(i)));
      label();
    };
    box.append(row);
  });
  app.append(box);
  // 作成済みの画像があれば、撮影回の行に書き添える（読み終わってから。読めないときは何も出さない）
  void dbx.listCreated(p).then((made) => {
    list.forEach((s, i) => {
      const slot = $('.made-slot', box.children[i]);
      const mine = made.filter((c) => dbx.createdOf(c, roundKey(s)));
      if (!mine.length) return slot.remove();
      const [c] = mine;
      const more = mine.length > 1 ? ` ほか${mine.length - 1}件` : '';
      slot.innerHTML = `<span class="m-badge" style="justify-self:end;line-height:1.3">作成済み ${createdDate(c.date)}</span><small class="note" style="line-height:1.3">${esc(c.what)}・${c.count}枚${more}</small>`;
    });
  });
  app.append(h(`<p class="note">選んだ撮影回の写真をまとめて読み込み、向きを自動で分けます。</p>`));
  const foot = h(`<div class="foot"><button class="btn" id="load"></button></div>`);
  app.append(foot);
  const label = () => {
    const sel = [...on].sort((a, b) => a - b);
    const n = sel.reduce((v, i) => v + list[i].files.length, 0);
    $('#load').textContent = sel.length ? `${sel.length}回分（${n}枚）を読み込む` : '撮影回を選んでください';
    $<HTMLButtonElement>('#load').disabled = !sel.length;
  };
  label();
  $('#load').onclick = () => loadRounds(p, [...on].sort((a, b) => a - b).map((i) => list[i]));
}

async function loadRounds(p: dbx.Patient, sel: dbx.Session[], resume?: RS.Work) {
  AS.release();
  const all = sel.flatMap((s) => s.files);
  const ov = h(`<div class="overlay"><div class="box has-x"><button class="ib box-x" id="xcancel" aria-label="読み込みを取り消す">${icon('close')}</button><p id="msg">Dropbox から縮小版を取得中… 0 / ${all.length} 枚</p><div class="progress"><div></div></div><p class="note">間違えたときは右上の ✕ で取り消せます</p></div></div>`);
  document.body.append(ov);
  // ✕ で取り消す（読み込みかけの写真は捨てて、撮影回を選ぶ画面に残る）
  let cancelled = false;
  $('#xcancel', ov).onclick = () => {
    cancelled = true;
    ov.remove();
    toast('読み込みを取り消しました');
  };
  const check = () => {
    if (cancelled) throw new Error('cancel');
  };
  const msg = (t: string) => (check(), ($('#msg', ov).textContent = t));
  // 読み込みが終わるまでは、いまの作業（rounds）を置き換えない
  let next: Round[] = [];
  try {
    // 分類・プレビューは縮小版で行い、元サイズは書き出す写真の分だけ後で取る
    next = sel.map((s) => {
      const isB = dbx.isBefore(s);
      return { name: isB ? 'Before' : s.name, label: roundLabel(s.name, isB), isBefore: isB, shots: [] };
    });
    // 届いた分から向きを判定し、その間に次のまとまりを取る（1 枚でも取れなければ、全体をやめて知らせる）
    const CHUNK = 12;
    const parts = sel.flatMap((s, ri) => Array.from({ length: Math.ceil(s.files.length / CHUNK) }, (_, i) => ({ ri, es: s.files.slice(i * CHUNK, (i + 1) * CHUNK) })));
    let done = 0;
    await inTurn(
      parts,
      async ({ es }) => {
        const files: File[] = [];
        for (const [i, f] of (await dbx.thumbnails(es.map((e) => e.path))).entries()) {
          check();
          files.push(f ?? (await dbx.download(es[i].path)));
        }
        return files;
      },
      async (files, { ri, es }) => {
        check();
        msg(`写真を読み込み、向きを判定中… ${done} / ${all.length} 枚`);
        await analyzeInto(next[ri], files, es.map((e) => (signal?: AbortSignal) => dbx.download(e.path, signal)), () => msg(`写真を読み込み、向きを判定中… ${++done} / ${all.length} 枚`));
      },
    );
    check();
  } catch (e) {
    if (cancelled) return;
    ov.remove();
    alert(String((e as Error).message ?? e));
    return;
  }
  ov.remove();
  rounds = next;
  patient = p;
  clearWork(p.path);
  made = [];
  makeSel = null;
  prompt.procedures = p.procedures;
  void MS.loadMaster();
  prompt.scope = p.fullFace ? '全顔モニター' : '部分モニター';
  const last = [...rounds].reverse().find((r) => !r.isBefore);
  const pr = last && PROGRESS_OPTIONS.find((o) => o.value.toLowerCase() === last.name.toLowerCase().replace(/\s/g, ''));
  if (pr) {
    progress = pr.value;
    prompt.progress = progressText(progress);
  }
  pushRecent(p);
  roundSessions = sel.map((s) => s.name);
  workScreen = 'make';
  if (resume) return resumeWork(resume);
  showMake();
}

// =====================================================================
// 端末の写真から作る
// =====================================================================
let localBusy: { side: 0 | 1; done: number; total: number } | null = null;
function showLocal() {
  setScreen('local');
  if (patient || rounds.length !== 2 || rounds[0].name !== 'Before' || rounds[1].name !== progress) {
    if (!localBusy && (patient || rounds.length !== 2)) {
      patient = null;
      clearWork(null);
      roundSessions = [];
      made = [];
      makeSel = null;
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
      prompt.progress = progressText(progress);
      rounds[1].name = progress;
      rounds[1].label = roundLabel(progress, false);
      $$('#progress .chip').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
  $('#go').onclick = () => (AS.mode() === 'moriya' ? showMake() : AS.openLocal(rounds, showLocal));
}

// =====================================================================
// 作るもの
// =====================================================================
/** 作るもの画面で選んでいるもの（患者を読み込み直すと解除） */
let makeSel: Purpose | null = null;

/** 経過シートの形: 写真の枚数と出力サイズから、1マスが縦長になりすぎない列×行を選ぶ */
function sheetShape(n: number, f: F.FinishSettings) {
  const C = F.contentSize(f);
  let best = { cols: Math.min(n, 4), rows: Math.ceil(n / 4), cost: Infinity };
  for (let cols = 1; cols <= 6; cols++)
    for (let rows = 1; rows <= 4; rows++) {
      const empty = cols * rows - n;
      if (empty < 0 || empty >= cols) continue;
      const cell = C.w / cols / (C.h / rows);
      // 顔写真が収まりやすい 4:5 前後を目安に、空きマスは少なく
      const cost = Math.abs(Math.log(cell / 0.8)) + empty * 0.35;
      if (cost < best.cost) best = { cols, rows, cost };
    }
  return { cols: best.cols, rows: best.rows };
}

/** 作るもの × 画像サイズの見本（マスの割り方） */
function makeSchematic(k: F.MakeKind, f: F.FinishSettings, max: number) {
  const n = rounds.filter((r) => r.shots.length).length;
  const C = F.contentSize(f);
  const lay: Layout = C.w / C.h < 0.7 ? 'tb' : 'lr';
  const [cols, rows] =
    k === 'pair'
      ? lay === 'lr'
        ? [2, 1]
        : [1, 2]
      : k === 'sheet'
        ? ((x) => [x.cols, x.rows])(sheetShape(Math.max(2, n), f))
        : k === 'stack'
          ? [2, 2]
          : k === 'multi'
            ? [multiCols, Math.ceil(Math.max(2, stockSel.length) / multiCols)]
            : [1, 1];
  const copies = k === 'singles' ? 2 : 1;
  const kk = max / Math.max(f.size.w * copies + (copies - 1) * f.size.w * 0.08, f.size.h);
  const W = Math.round(f.size.w * kk), H = Math.round(f.size.h * kk), gap = Math.round(f.size.w * 0.08 * kk);
  const c = document.createElement('canvas');
  const TW = W * copies + gap * (copies - 1);
  c.width = TW * 2;
  c.height = H * 2;
  c.style.width = `${TW}px`;
  c.style.height = `${H}px`;
  const g = c.getContext('2d')!;
  g.scale(2, 2);
  for (let i = 0; i < copies; i++) {
    const x0 = i * (W + gap);
    g.fillStyle = '#000';
    g.fillRect(x0, 0, W, H);
    const cw = W / cols, ch = H / rows;
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        g.fillStyle = (x + y + i) % 2 ? '#73787f' : '#5c6069';
        // 頭の目安（マスの中の楕円）
        const cx = x0 + (x + 0.5) * cw, cy = (y + 0.45) * ch;
        const rx = Math.min(cw * 0.3, ch * 0.24);
        g.beginPath();
        g.ellipse(cx, cy, rx, rx * 1.3, 0, 0, Math.PI * 2);
        g.fill();
      }
    g.strokeStyle = 'rgba(255,255,255,.28)';
    g.lineWidth = 1;
    for (let x = 1; x < cols; x++) (g.beginPath(), g.moveTo(x0 + x * cw, 0), g.lineTo(x0 + x * cw, H), g.stroke());
    for (let y = 1; y < rows; y++) (g.beginPath(), g.moveTo(x0, y * ch), g.lineTo(x0 + W, y * ch), g.stroke());
    g.strokeRect(x0 + 0.5, 0.5, W - 1, H - 1);
  }
  return c;
}

/** サイズの選び方: いつも出すのは縦 1080×1350 と正方形。ほかとカスタムは「ほかのサイズ」に折りたたむ */
function sizeChips(mk: F.MakeKind) {
  const chip = (p: (typeof F.SIZE_PRESETS)[number]) =>
    `<button class="chip ${fin.size.preset === p.id ? 'on' : ''}" data-size="${p.id}">${p.label}<small>${p.w}×${p.h}</small></button>`;
  const presets = F.SIZE_PRESETS.filter((p) => F.PRESETS_FOR[mk].includes(p.id));
  const main = presets.filter((p) => F.MAIN_PRESETS.includes(p.id));
  const rest = presets.filter((p) => !F.MAIN_PRESETS.includes(p.id));
  const custom = fin.size.preset === 'custom';
  const open = custom || rest.some((p) => p.id === fin.size.preset);
  return `<div class="chips wrap">${main.map(chip).join('')}</div>
    <details class="more"${open ? ' open' : ''}><summary>ほかのサイズ（${rest.map((p) => p.label.replace(/\s.*$/, '')).join('・')}・カスタム）</summary>
    <div class="chips wrap">${rest.map(chip).join('')}<button class="chip ${custom ? 'on' : ''}" data-size="custom">カスタム</button></div>
    <div class="wh ${custom ? '' : 'hidden'}"><label>幅<input id="sw" type="number" inputmode="numeric" min="100" max="4000" value="${fin.size.w}"></label>
    <span>×</span><label>高さ<input id="shh" type="number" inputmode="numeric" min="100" max="4000" value="${fin.size.h}"></label><span class="note">px</span></div></details>`;
}
/** いつも出す目的（ほかは「ほかの目的」に折りたたむ） */
const MAIN_PURPOSES: Purpose[] = ['post', 'single'];

function showMake() {
  if (screen !== 'make') (makeSize = sizeKey()), (makeLay = autoLay());
  setScreen('make');
  const hasB = rounds.some((r) => r.isBefore && r.shots.length);
  const hasA = afterRounds().length > 0;
  const withShots = rounds.filter((r) => r.shots.length).length;
  const total = rounds.reduce((v, r) => v + r.shots.length, 0);
  const needBA = hasB && hasA ? '' : '術前と術後の両方の写真が必要です';
  const why: Record<Purpose, string> = {
    post: needBA,
    part: needBA,
    stack: needBA,
    reel: needBA,
    campaign: needBA,
    single: total ? '' : '写真がありません',
    sheet: withShots >= 2 ? '' : '撮影回が2回分以上必要です',
    multi: stock.length >= 2 ? '' : `ストックが${stock.length ? 'あと' + (2 - stock.length) + '件' : '2件以上'}必要です（書き出し画面の「ストックに入れる」から）`,
  };
  if (makeSel && why[makeSel]) makeSel = null;
  const ill: Record<Purpose, string> = {
    post: '<i class="a"></i><i class="b"></i>',
    part: '<i class="a zoom"></i><i class="b zoom"></i>',
    stack: '<i class="a sm"></i><i class="b sm"></i><i class="a sm zoom"></i><i class="b sm zoom"></i>',
    sheet: '<i class="a sm"></i><i class="m1 sm"></i><i class="m2 sm"></i><i class="b sm"></i>',
    reel: '<i class="b reel"></i>',
    campaign: '<i class="a dash"></i><i class="gap"></i><i class="b dash"></i>',
    multi: '<i class="a sm"></i><i class="b sm"></i><i class="m1 sm"></i><i class="m2 sm"></i>',
    single: '<i class="b solo"></i>',
  };
  const title = patient ? esc(patient.kana || patient.karte) : '端末の写真';
  const cl = PF.activeClinic(), dr = PF.activeDoctor();
  app.replaceChildren(h(topBar(backBtn(), title)), h(prog(1)));
  const who = h(`<button class="card whobar" id="who">${icon('logo', 18)}<span><b>${esc(cl.name)}</b>${dr ? `・${esc(dr.name)}` : '・医師 未設定'}</span><small>院・医師を変える</small>${icon('chev', 16)}</button>`);
  who.onclick = () => showProfiles(showMake);
  app.append(who);
  app.append(h(`<h2 class="sect">目的</h2>`));
  const grid = h(`<div class="makes"></div>`);
  const restOpen = !!makeSel && !MAIN_PURPOSES.includes(makeSel);
  const more = h(`<details class="more"${restOpen ? ' open' : ''}><summary>ほかの目的（${PURPOSES.filter((d) => !MAIN_PURPOSES.includes(d.id)).map((d) => d.label).join('・')}）</summary><div class="makes"></div></details>`);
  const restGrid = $('.makes', more);
  PURPOSES.forEach((d) => {
    const k = d.id;
    const on = makeSel === k;
    const b = h(`<button class="make ${on ? 'on' : ''}" aria-pressed="${on}" ${why[k] ? 'disabled' : ''}><span class="ill ${d.kind} p-${k}">${ill[k]}</span><b>${d.label}</b>
      <small>${why[k] || d.sub}</small></button>`);
    b.onclick = () => {
      if (makeSel === k) return;
      if (makeSel) finKept.set(makeSel, { fin: F.cloneFinish(fin), from: finFrom, clinic: PF.activeClinic().id });
      makeSel = k;
      purpose = k;
      kind = d.kind;
      const t = F.defaultTemplate(templates, d.kind);
      const mine = finKept.get(k);
      fin = F.cloneFinish(mine ? mine.fin : t.settings);
      finFrom = mine ? mine.from : t;
      if (mine?.clinic !== PF.activeClinic().id) applyClinic(fin);
      makeSize = sizeKey();
      makeLay = autoLay();
      showMake();
    };
    (MAIN_PURPOSES.includes(k) ? grid : restGrid).append(b);
  });
  app.append(grid, more);

  // 目的ごとの選択（部位・2段組みの組み方）
  if (makeSel === 'part' || makeSel === 'stack') {
    const opt = h(`<section class="card makeopt"></section>`);
    if (makeSel === 'stack')
      opt.append(
        h(`<div class="fld"><span>組み方</span><div class="chips wrap" id="smode">
          <button class="chip ${stackMode === 'zoom' ? 'on' : ''}" data-m="zoom">上に全体・下にアップ</button>
          <button class="chip ${stackMode === 'angles' ? 'on' : ''}" data-m="angles">2つの向きを上下に</button></div></div>`),
      );
    if (makeSel === 'part' || stackMode === 'zoom')
      opt.append(
        h(`<div class="fld"><span>寄る部位</span><div class="chips wrap" id="parts">${(Object.keys(PART_LABEL) as Part[])
          .map((k) => `<button class="chip ${partSel === k ? 'on' : ''}" data-p="${k}">${PART_LABEL[k]}</button>`)
          .join('')}</div><small class="note">顔の位置から自動で寄せます。調整の画面で直せます。</small></div>`),
      );
    $$<HTMLButtonElement>('[data-m]', opt).forEach((b) => (b.onclick = () => ((stackMode = b.dataset.m as 'zoom' | 'angles'), showMake())));
    $$<HTMLButtonElement>('[data-p]', opt).forEach((b) => (b.onclick = () => ((partSel = b.dataset.p as Part), showMake())));
    app.append(opt);
  }

  // 画像サイズ（目的を選ぶと出る。顔の大きさはこのサイズを基準に決まる。仕上げでも変えられる）
  if (makeSel) {
    const mk = purposeDef(makeSel).kind;
    const sz = h(`<section class="card makesize"><h2 class="sect">画像サイズ<span class="note">${fin.size.w}×${fin.size.h}${mk === 'singles' ? '（1枚ごと）' : ''}</span></h2>
      <div class="makesize-b"><div class="makesize-pv"></div><div class="makesize-c">
      ${sizeChips(mk)}
      <p class="note">仕上げの画面でも変えられます。</p></div></div></section>`);
    $('.makesize-pv', sz).append(makeSchematic(mk, fin, 150));
    app.append(sz);
    $$<HTMLButtonElement>('[data-size]', sz).forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.size!;
        const p = F.SIZE_PRESETS.find((x) => x.id === id);
        fin.size = p ? { w: p.w, h: p.h, preset: id } : { ...fin.size, preset: 'custom' };
        showMake();
      };
    });
    const sw = $<HTMLInputElement>('#sw', sz), shh = $<HTMLInputElement>('#shh', sz);
    sw.onchange = shh.onchange = () => {
      const w = Math.min(4000, Math.max(100, Number(sw.value) || fin.size.w));
      const hh = Math.min(4000, Math.max(100, Number(shh.value) || fin.size.h));
      fin.size = { w, h: hh, preset: 'custom' };
      showMake();
    };
  }
  app.append(
    h(`<div class="foot"><button class="btn" id="next" ${makeSel ? '' : 'disabled'}>${
      makeSel ? `${makeSel === 'multi' ? 'ストックから選ぶ' : '写真を選ぶ'} ${icon('chev', 18)}` : '目的を選んでください'
    }</button></div>`),
  );
  $('#next').onclick = () => makeSel && startMake(makeSel);
  if (makeSel && makeSel !== 'multi' && hasKept()) {
    const again = h(`<section class="card rowx"><span>前に選んだ写真と調整が残っています</span><button class="chip" id="again">自動で選び直す</button></section>`);
    $('#next').parentElement!.before(again);
    $('#again', again).onclick = () => {
      const k = makeKey();
      kept.delete(k);
      if (built === k) built = null;
      startMake(makeSel!);
    };
  }

  if (made.length) {
    app.append(h(`<h2 class="sect">${patient ? 'この患者で' : 'ここで'}作ったもの</h2>`));
    app.append(
      h(`<div class="list">${made
        .map((m) => `<div class="madeRow"><b>${F.MAKE_LABEL[m.kind]}</b><small>${esc(m.desc)}</small><span>${icon('check', 14)}${m.at}</span></div>`)
        .join('')}</div>`),
    );
  }
  $('#back').onclick = () => (patient ? showPatient(patient) : rounds.some((r) => r.shots.length) ? showLocal() : showTop());
}

/** 目的・画像サイズを決めたあと、写真の選択へ（fin はすでに目的の型＋選んだサイズ） */
function startMake(p: Purpose) {
  if (p !== 'multi') stash(); // 複数症例はストックだけを使うので、今の写真はそのまま残す
  purpose = p;
  kind = purposeDef(p).kind;
  if (p === 'multi') {
    if (!stockSel.length) stockSel = stock.slice(0, 4).map((e) => e.id);
    showStock();
  } else if (kind === 'single') {
    if (!useKept()) singles = [];
    setBuilt();
    showSingle();
  } else if (kind === 'sheet') {
    if (!useKept() || !sheet) initSheet();
    else if (sizeKey() !== makeSize) Object.assign(sheet, sheetShape(Math.max(1, sheet.picks.length), fin));
    setBuilt();
    showSheet();
  } else {
    if (afterIdx < 0 || !rounds[afterIdx] || rounds[afterIdx].isBefore || !rounds[afterIdx].shots.length) afterIdx = afterRounds().at(-1)!.i;
    openPairs();
    // 目的の画面でサイズを変えて、合う並びが変わったときだけ、並びをそろえ直す
    if (sizeKey() !== makeSize && autoLay() !== makeLay) for (const x of pairs) x.layout = autoLay();
    showSuggest();
  }
}
/** 目的の画面に入ったときのサイズと、それに合う並び */
let makeSize = '', makeLay: Layout = 'lr';
const sizeKey = () => `${fin.size.w}x${fin.size.h}`;
/** 縦長すぎる出力（ストーリーズなど）は上下、それ以外は左右に並べる */
const autoLay = (): Layout => {
  const C = F.contentSize(fin);
  return C.w / C.h < 0.7 ? 'tb' : 'lr';
};
/** 覚えるときの見出し。写真の選び方が変わるもの（目的・寄る部位・術後の時期）ごとに分ける */
const makeKey = () => {
  if (kind === 'single' || kind === 'sheet') return purpose;
  const i = rounds[afterIdx] && !rounds[afterIdx].isBefore && rounds[afterIdx].shots.length ? afterIdx : (afterRounds().at(-1)?.i ?? -1);
  return `${purpose}|${purpose === 'part' ? partSel : ''}|${i}`;
};
const shotsKey = () => rounds.map((r) => r.shots.map((s) => `${s.id}:${s.skip ? 'skip' : s.angle}`).join()).join('/');
const hasWork = (k: Kept) => k.pairs.length > 0 || k.singles.length > 0 || !!k.sheet?.picks.length;
const hasKept = () => {
  const k = built === makeKey() ? { pairs, singles, sheet, sheetSel, shots: builtShots } : kept.get(makeKey());
  return !!k && hasWork(k) && k.shots === shotsKey();
};
const setBuilt = () => ((built = makeKey()), (builtShots = shotsKey()));
/** 今の写真と調整を覚えて、画面のぶんは空にする */
function stash() {
  if (built) kept.set(built, { pairs, singles, sheet, sheetSel, shots: builtShots });
  built = null;
  pairs = [];
  singles = [];
  sheet = null;
  sheetSel = 0;
}
/** 覚えていたものを戻す。写真を足した・分類を直したあとは戻さない（false） */
function useKept(): boolean {
  const k = kept.get(makeKey());
  if (!k || !hasWork(k) || k.shots !== shotsKey()) return false;
  ({ pairs, singles, sheet, sheetSel } = k);
  return true;
}
/** 比較ペアを、覚えていればそれで、なければ自動で組む */
function openPairs() {
  const old = kept.get(makeKey())?.pairs ?? [];
  if (!useKept()) {
    buildPairs();
    keepSame(old);
  }
  // 2段組みの下段は、寄る部位を変えたときだけ組み直す
  if (purpose === 'stack') for (const p of pairs) if (p.zoom?.part !== partSel) p.zoom = zoomOf(p.angle, p.before.shot, p.after.shot);
  setBuilt();
}
/** 組み直したペアのうち、写真が前と同じものは、前の調整をそのまま使う */
function keepSame(old: PairItem[]) {
  for (const p of pairs) {
    const o = old.find((x) => x.angle === p.angle);
    if (o && o.before.shot === p.before.shot && o.after.shot === p.after.shot) Object.assign(p, o);
  }
}

// =====================================================================
// 写真の提案（比較ペア・1枚ずつ）
// =====================================================================
function buildPairs() {
  const lay = autoLay();
  pairs = makePairs(usable(rounds[beforeIdx()].shots), usable(rounds[afterIdx].shots), wholeFace(purpose === 'part' ? partSel : null)).map((p) => ({
    angle: p.angle,
    before: newSide(p.before),
    after: newSide(p.after),
    use: true,
    layout: lay,
    part: purpose === 'part' ? partSel : null,
    zoom: purpose === 'stack' ? zoomOf(p.angle, p.before, p.after) : null,
  }));
}
/** 2段組みの下段（同じ写真で部位に寄る。上段とは別に調整できる） */
const zoomOf = (angle: Angle, b: Shot, a: Shot): PairState => ({ angle, before: newSide(b), after: newSide(a), part: partSel });
/** 2段組みの1画像にまとめるペア（2つの向きのときは2組ずつ） */
function stackGroups(list: PairItem[]): PairItem[][] {
  if (stackMode === 'zoom') return list.map((p) => [p]);
  const out: PairItem[][] = [];
  for (let i = 0; i < list.length; i += 2) out.push(list.slice(i, i + 2));
  return out;
}
let reelInsetOn = true;
function diffNote(p: PairState) {
  const d = Math.abs(p.before.shot.a.yaw - p.after.shot.a.yaw) + Math.abs(p.before.shot.a.pitch - p.after.shot.a.pitch);
  const warn: string[] = [];
  const board = [p.before.shot, p.after.shot].filter(hasBoard).map((s) => (s === p.before.shot ? '術前' : '術後'));
  if (board.length) warn.push(`${board.join('・')}に記録ボードが写っています。写真を選び直してください`);
  if (p.before.shot.angle !== p.after.shot.angle) warn.push(`術前は「${ANGLE_LABEL[p.before.shot.angle]}」の写真です`);
  if (d > 12) warn.push(`向きの差 ${d.toFixed(0)}°。向きが近い写真に選び直すとそろいます`);
  if (!warn.length) return `<span>向きの差 ${d.toFixed(0)}°</span>`;
  return warn.map((w) => `<span class="warnTxt">${w}</span>`).join('');
}
/** オン・オフのスイッチ（押すと切り替わる。今の状態を「オン／オフ」で示す） */
const toggle = (id: string, on: boolean, disabled = false) =>
  `<button class="tg" id="${id}" role="switch" aria-checked="${on}" aria-pressed="${on}" ${disabled ? 'disabled' : ''}><i></i><span>${on ? 'オン' : 'オフ'}</span></button>`;
const layoutSeg = (on: (k: Layout) => boolean, attr: string, id = '') =>
  `<div class="seg" ${id ? `id="${id}"` : ''} role="group" aria-label="並び">${(['lr', 'tb'] as Layout[])
    .map(
      (k) =>
        `<button ${attr}="${k}" class="${on(k) ? 'on' : ''}" aria-label="${k === 'lr' ? '左右に並べる' : '上下に並べる'}">${icon(k, 18)}<span>${k === 'lr' ? '左右' : '上下'}</span></button>`,
    )
    .join('')}</div>`;
function itemOfPair(p: PairItem): F.Item {
  const al = rounds[afterIdx].label;
  if (kind === 'singles') return { kind: 'singles', pair: p, afterLabel: al };
  if (kind === 'reel') return { kind: 'reel', pair: p, afterLabel: al, inset: reelInsetOn };
  if (kind === 'stack') return stackItem([p]);
  return { kind: 'pair', pair: p, layout: p.layout, afterLabel: al };
}
function stackItem(g: PairItem[]): F.Item {
  const al = rounds[afterIdx].label;
  if (stackMode === 'zoom') {
    const p = g[0];
    p.zoom ??= zoomOf(p.angle, p.before.shot, p.after.shot);
    return { kind: 'stack', rows: [{ pair: p, afterLabel: al }, { pair: p.zoom, afterLabel: al }], ratio: 0.5 };
  }
  return { kind: 'stack', rows: g.map((p) => ({ pair: p, afterLabel: al })), ratio: g.length > 1 ? 0.5 : 1 };
}
/** 調整できる場所（2段組みの上段・下段、リール表紙の背景・小窓） */
const editParts = (it: F.Item): string[] =>
  it.kind === 'stack' ? (it.rows.length > 1 ? ['上段', '下段'] : ['']) : it.kind === 'reel' ? (it.inset ? ['背景', '小窓'] : ['']) : it.kind === 'multi' ? [] : [''];
/** プレビュー（1枚ずつは2枚を横に並べる） */
function previewOf(item: F.Item, maxW = 520) {
  // 小さい出力（キャンペーン小窓など）は等倍まで、大きい出力は画面に収まる大きさで
  const scale = Math.min(1, maxW / (fin.size.w * (item.kind === 'singles' ? 2.05 : 1)), (item.kind === 'reel' ? 700 : 900) / fin.size.h);
  const outs = F.renderItem(item, fin, base(), scale);
  const wrap = h(`<div class="pv ${item.kind === 'singles' ? 'duo' : ''}"></div>`);
  outs.forEach((c) => wrap.append(item.kind === 'reel' ? c : bandGuide(c)));
  return wrap;
}

/**
 * 投稿1枚（1080×1350）のとき、いつも上下に乗る帯の位置の目安（点線と薄い影）をプレビューに重ねる。
 * 画面に重ねるだけで、書き出す画像には入らない。帯を置く機能ではない。
 */
function bandGuide(c: HTMLCanvasElement): HTMLElement {
  if (fin.size.w !== 1080 || fin.size.h !== 1350) return c;
  const t = (F.POST_VIEW.top / 1350) * 100, b = (F.POST_VIEW.bottom / 1350) * 100;
  const g = h(`<span class="bandg"><i class="bg-top" style="height:${t}%"></i><i class="bg-bot" style="top:${b}%"></i><em style="top:${t}%">帯の目安</em></span>`);
  g.prepend(c);
  return g;
}

function showSuggest() {
  const restore = setScreen('suggest');
  const ar = afterRounds();
  app.replaceChildren(
    h(topBar(backBtn('目的に戻る'), `${purposeDef(purpose).label}<small id="cnt"></small>`)),
    h(prog(2)),
  );
  const bar = h(`<div class="pairbar"></div>`);
  if (ar.length > 1)
    bar.append(h(`<div class="chips" id="after"><span class="note">術後</span>${ar.map((x) => `<button class="chip ${x.i === afterIdx ? 'on' : ''}" data-i="${x.i}">${esc(shortLabel(x.r))}</button>`).join('')}</div>`));
  if (kind === 'pair') bar.append(h(`<div class="lay"><span class="note">並び（全部）</span>${layoutSeg((k) => pairs.length > 0 && pairs.every((p) => p.layout === k), 'data-l', 'layout')}</div>`));
  if (bar.childElementCount) app.append(bar);
  const listEl = h(`<div class="posts"></div>`);
  const fixEl = h(`<div></div>`);
  app.append(listEl, fixEl, h(`<div class="foot"><button class="btn" id="next"></button></div>`));
  const updateCount = () => {
    const n = pairs.filter((p) => p.use).length;
    $('#cnt').textContent = `${n} / ${pairs.length}`;
    const m = items().length * (kind === 'singles' ? 2 : 1);
    $('#next').innerHTML = n ? `仕上げへ（${m}枚）${icon('chev', 18)}` : '使う写真を選んでください';
    $<HTMLButtonElement>('#next').disabled = !n;
  };
  const drawList = () => {
    listEl.replaceChildren();
    if (!pairs.length) listEl.append(h(`<p class="note">同じ向きの術前・術後がそろった写真がありません。下の「分類を直す」で向きを変えてください。</p>`));
    pairs.forEach((p) => {
      const card = h(`<article class="post ${p.use ? '' : 'off'}">
        <div class="post-h">
          <button class="ck" aria-pressed="${p.use}" aria-label="書き出しに使う">${icon('check', 16)}</button>
          <select class="anglesel" aria-label="向き">${ANGLES.map((g) => `<option value="${g}" ${g === p.angle ? 'selected' : ''}>${ANGLE_LABEL[g]}</option>`).join('')}</select>
          ${kind === 'pair' ? layoutSeg((k) => p.layout === k, 'data-pl') : ''}
        </div>
        <button class="preview" data-act="e" aria-label="調整（位置・ぼかし・色）を開く"></button>
        <div class="post-f">
          <button class="ib sm lab" data-act="b" aria-label="術前の写真を選び直す">${icon('swap', 15)}<span>術前</span></button>
          <button class="ib sm lab" data-act="a" aria-label="術後の写真を選び直す">${icon('swap', 15)}<span>術後</span></button>
          <button class="ib sm lab cmp" data-act="c" aria-label="押している間、色補正なしで表示">${icon('compare', 15)}<span>元の色</span></button>
          <span class="note diff">${diffNote(p)}</span>
          ${editParts(itemOfPair(p))
            .map((t, j) => `<button class="pill" data-act="e" data-part="${j}">${icon('sliders', 16)}${t ? t + 'を' : ''}調整</button>`)
            .join('')}
        </div></article>`);
      const prev = $('.preview', card);
      const show = (raw: boolean) => {
        const keep = settings.colorMatch;
        if (raw) settings.colorMatch = 0;
        prev.replaceChildren(previewOf(itemOfPair(p)));
        settings.colorMatch = keep;
      };
      show(false);
      const cmp = $<HTMLButtonElement>('.cmp', card);
      cmp.onpointerdown = (e) => {
        e.preventDefault();
        cmp.classList.add('on');
        show(true);
      };
      cmp.onpointerup = cmp.onpointerleave = cmp.onpointercancel = () => cmp.classList.contains('on') && (cmp.classList.remove('on'), show(false));
      cmp.oncontextmenu = (e) => e.preventDefault();
      const ck = $<HTMLButtonElement>('.ck', card);
      ck.onclick = () => {
        p.use = !p.use;
        ck.setAttribute('aria-pressed', String(p.use));
        card.classList.toggle('off', !p.use);
        updateCount();
      };
      $$<HTMLButtonElement>('button[data-pl]', card).forEach((b) => {
        b.onclick = () => {
          p.layout = b.dataset.pl as Layout;
          showSuggest();
        };
      });
      $<HTMLSelectElement>('.anglesel', card).onchange = (e) => {
        p.angle = (e.target as HTMLSelectElement).value as Angle;
        if (p.zoom) p.zoom.angle = p.angle;
        drawList();
      };
      $$<HTMLButtonElement>('button[data-act]', card).forEach((b) => {
        b.onclick = () => {
          const act = b.dataset.act;
          if (act === 'c') return;
          if (act === 'e') editItem(itemOfPair(p), showSuggest, Number(b.dataset.part ?? 0));
          else
            chooseShot(
              act === 'b' ? rounds[beforeIdx()].shots : rounds[afterIdx].shots,
              p[act === 'b' ? 'before' : 'after'].shot,
              p.angle,
              act === 'b' ? '術前' : '術後',
              { shot: p[act === 'b' ? 'after' : 'before'].shot, label: act === 'b' ? '術後' : '術前' },
              (s) => {
                const w = act === 'b' ? 'before' : 'after';
                const o = act === 'b' ? 'after' : 'before';
                p[w] = newSide(s);
                // 選び直したら、もう一方の手での位置・大きさも外して、自動の大きさ合わせからやり直す（ぼかしはそのまま）
                p[o] = { ...p[o], adj: newSide(p[o].shot).adj };
                if (p.zoom) (p.zoom[w] = newSide(s)), (p.zoom[o] = { ...p.zoom[o], adj: newSide(p.zoom[o].shot).adj });
                drawList();
              },
            );
        };
      });
      listEl.append(card);
    });
    // 分類の手直し
    const b = rounds[beforeIdx()], a = rounds[afterIdx];
    const unpaired = [...b.shots.map((s) => ['B', s] as const), ...a.shots.map((s) => ['A', s] as const)].filter(
      ([, s]) => !pairs.some((p) => p.before.shot === s || p.after.shot === s),
    );
    fixEl.replaceChildren();
    if (unpaired.length) {
      const fix = h(`<details class="card fix"><summary>${icon('photos', 18)}分類を直す<span class="note">ペアに使っていない写真 ${unpaired.length} 枚</span></summary></details>`);
      unpaired.forEach(([lab, s]) => {
        const row = h(`<div class="fixrow"><span class="badge sm">${lab}</span><select aria-label="向き">${ANGLES.map(
          (g) => `<option value="${g}" ${!s.skip && g === s.angle ? 'selected' : ''}>${ANGLE_LABEL[g]}</option>`,
        ).join('')}<option value="skip" ${s.skip ? 'selected' : ''}>${SKIP_LABEL}（使わない）</option></select></div>`);
        row.prepend(thumb(s, 56));
        $<HTMLSelectElement>('select', row).onchange = (e) => {
          const v = (e.target as HTMLSelectElement).value;
          s.skip = v === 'skip';
          if (!s.skip) s.angle = v as Angle;
          const keep = pairs;
          buildPairs();
          keepSame(keep);
          setBuilt();
          drawList();
        };
        fix.append(row);
      });
      fixEl.append(fix);
    }
    updateCount();
  };
  drawList();
  $('#back').onclick = showMake;
  $$<HTMLButtonElement>('#after .chip').forEach((b) => {
    b.onclick = () => {
      stash();
      afterIdx = Number(b.dataset.i);
      openPairs();
      showSuggest();
    };
  });
  $$<HTMLButtonElement>('#layout button').forEach((b) => {
    b.onclick = () => {
      for (const p of pairs) p.layout = b.dataset.l as Layout;
      showSuggest();
    };
  });
  $('#next').onclick = showFinish;
  restore();
}

/** 候補（同じ向きを先頭に）から選び直す */
/**
 * 候補の写真を大きく見る。比べる相手（ペアのもう一方）を左に、候補を右に並べ、前後の候補に送れる。
 * 「この写真にする」で決める。
 */
function viewShots(list: Shot[], start: number, o: { cur: Shot; title: string; ref?: { shot: Shot; label: string }; onPick: (s: Shot) => void }) {
  let i = start;
  const ov = h(`<div class="overlay viewer" role="dialog" aria-label="${o.title}の候補を大きく見る">
    <div class="vw-top">${backBtnUi({ label: '候補の一覧に戻る', attrs: 'data-v="close"' })}<b class="vw-t"></b><span class="note vw-n"></span></div>
    <div class="vw-stage">${o.ref ? '<figure class="vw-ref"><figcaption></figcaption></figure>' : ''}<figure class="vw-cand"><figcaption></figcaption></figure></div>
    <div class="vw-foot">
      <button class="btn ghost" data-v="prev" aria-label="前の候補">${icon('left', 18)}前</button>
      <button class="btn" data-v="pick"></button>
      <button class="btn ghost" data-v="next" aria-label="次の候補">次${icon('right', 18)}</button></div></div>`);
  const fig = (sel: string, sh: Shot, cap: string) => {
    const f = $(sel, ov);
    f.querySelector('canvas')?.remove();
    f.prepend(thumb(sh, 1200));
    f.querySelector('figcaption')!.textContent = cap;
  };
  if (o.ref) fig('.vw-ref', o.ref.shot, `比べる相手：${o.ref.label}（${shotLabel(o.ref.shot)}）`);
  const draw = () => {
    const sh = list[i];
    const d = o.ref ? Math.round(Math.abs(sh.a.yaw - o.ref.shot.a.yaw) + Math.abs(sh.a.pitch - o.ref.shot.a.pitch)) : null;
    fig('.vw-cand', sh, `${o.title}の候補：${shotLabel(sh)}${d !== null ? `・向きの差 ${d}°` : ''}${sh === o.cur ? '（いま使っている写真）' : ''}`);
    $('.vw-t', ov).textContent = `${o.title}の候補`;
    $('.vw-n', ov).textContent = `${i + 1} / ${list.length}`;
    const pick = $<HTMLButtonElement>('[data-v="pick"]', ov);
    pick.disabled = sh === o.cur;
    pick.innerHTML = sh === o.cur ? 'いま使っている写真' : `${icon('check', 18)}この写真にする`;
    $<HTMLButtonElement>('[data-v="prev"]', ov).disabled = i === 0;
    $<HTMLButtonElement>('[data-v="next"]', ov).disabled = i === list.length - 1;
  };
  const go = (d: number) => {
    const n = i + d;
    if (n < 0 || n >= list.length) return;
    i = n;
    draw();
  };
  const close = () => (ov.remove(), document.removeEventListener('keydown', key));
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', key);
  $('[data-v="close"]', ov).onclick = close;
  $('[data-v="prev"]', ov).onclick = () => go(-1);
  $('[data-v="next"]', ov).onclick = () => go(1);
  $('[data-v="pick"]', ov).onclick = () => {
    close();
    o.onPick(list[i]);
  };
  // 左右にスワイプで前後の候補へ
  let sx: number | null = null;
  const stage = $('.vw-stage', ov);
  stage.addEventListener('pointerdown', (e) => (sx = e.clientX));
  stage.addEventListener('pointerup', (e) => {
    if (sx !== null && Math.abs(e.clientX - sx) > 50) go(e.clientX < sx ? 1 : -1);
    sx = null;
  });
  draw();
  document.body.append(ov);
}

function chooseShot(list: Shot[], cur: Shot, angle: Angle, title: string, ref: { shot: Shot; label: string } | undefined, done: (s: Shot) => void) {
  const rank = (s: Shot) => (s.skip ? 2 : s.angle === angle ? 0 : 1);
  const sorted = list.slice().sort((x, y) => rank(x) - rank(y) || poseDistance(x, cur) - poseDistance(y, cur));
  const ov = h(`<div class="overlay sheet-wrap"><div class="sheet" role="dialog" aria-label="${title}の候補">
    <div class="grab"></div><div class="sheet-h"><b>${title}の候補</b><span class="note">${ANGLE_LABEL[angle]}を先頭に・押すと大きく見られます</span>
    <button class="ib" id="close" aria-label="閉じる">${icon('close')}</button></div><div class="pickgrid"></div></div></div>`);
  const grid = $('.pickgrid', ov);
  for (const s of sorted) {
    const b = h(`<button class="pick ${cur === s ? 'on' : ''}" aria-label="${shotLabel(s)}の写真を大きく見る"><span>${shotLabel(s)}</span><i class="zoomhint">${icon('zoom', 14)}</i></button>`);
    b.prepend(thumb(s, 240));
    // 押すと大きく見る（そこで「この写真にする」）
    b.onclick = () =>
      viewShots(sorted, sorted.indexOf(s), {
        cur,
        title,
        ref,
        onPick: (x) => {
          ov.remove();
          done(x);
        },
      });
    grid.append(b);
  }
  $('#close', ov).onclick = () => ov.remove();
  ov.onclick = (e) => e.target === ov && ov.remove();
  document.body.append(ov);
}

// =====================================================================
// 写真の提案（単体）
// =====================================================================
let singleRound = 0;
function showSingle() {
  const restore = setScreen('single');
  if (!rounds[singleRound]?.shots.length) singleRound = Math.max(0, rounds.findIndex((r) => r.shots.length));
  app.replaceChildren(h(topBar(backBtn('目的に戻る'), `単体<small>${singles.length}枚</small>`)), h(prog(2)));
  if (singles.length) {
    app.append(h(`<h2 class="sect">選んだ写真</h2>`));
    const row = h(`<div class="chosen"></div>`);
    singles.forEach((s, i) => {
      const it: F.Item = { kind: 'single', side: s.side, angle: s.angle, label: rounds[s.round].label };
      const c = h(`<div class="chosen-c"><button class="preview" aria-label="調整（位置・ぼかし・色）を開く"></button>
        <div class="chosen-f"><small>${esc(shortLabel(rounds[s.round]))}・${ANGLE_LABEL[s.angle]}</small>
          <button class="ib sm" data-x aria-label="外す">${icon('close', 16)}</button><button class="pill sm" data-e>${icon('sliders', 14)}調整</button></div></div>`);
      $('.preview', c).append(previewOf(it, 200));
      const edit = () => editItem(it, showSingle);
      $('.preview', c).onclick = edit;
      $('[data-e]', c).onclick = edit;
      $('[data-x]', c).onclick = () => {
        singles.splice(i, 1);
        showSingle();
      };
      row.append(c);
    });
    app.append(row);
  }
  app.append(
    h(`<div class="chips" id="rounds">${rounds
      .map((r, i) => (r.shots.length ? `<button class="chip ${i === singleRound ? 'on' : ''}" data-i="${i}">${esc(shortLabel(r))}<small>${r.shots.length}</small></button>` : ''))
      .join('')}</div>`),
  );
  const grid = h(`<div class="pickgrid big"></div>`);
  const r = rounds[singleRound];
  [...ANGLES.flatMap((g) => usable(r.shots).filter((s) => s.angle === g)), ...r.shots.filter((s) => s.skip)].forEach((s) => {
    const picked = singles.some((x) => x.side.shot === s);
    const b = h(`<button class="pick ${picked ? 'on' : ''}" aria-pressed="${picked}"><span>${shotLabel(s)}</span><i class="pk">${icon('check', 12)}</i></button>`);
    b.prepend(thumb(s, 200));
    b.onclick = () => {
      const i = singles.findIndex((x) => x.side.shot === s);
      if (i >= 0) singles.splice(i, 1);
      else singles.push({ side: newSide(s), angle: s.angle, round: singleRound });
      showSingle();
    };
    grid.append(b);
  });
  app.append(grid);
  app.append(h(`<div class="foot"><button class="btn" id="next" ${singles.length ? '' : 'disabled'}>${singles.length ? `仕上げへ（${singles.length}枚）` : '写真をタップして選んでください'}</button></div>`));
  $('#back').onclick = showMake;
  $$<HTMLButtonElement>('#rounds .chip').forEach((b) => (b.onclick = () => ((singleRound = Number(b.dataset.i)), showSingle())));
  $('#next').onclick = showFinish;
  restore();
}

// =====================================================================
// 経過シートの設定
// =====================================================================
function bestShot(r: Round, angle: Angle, ref?: Shot) {
  const same = usable(r.shots).filter((s) => s.angle === angle);
  const list = same.length ? same : [];
  if (!list.length) return null;
  const cost = (s: Shot) => (ref ? poseDistance(s, ref) : 0) + boardPenalty(s) + framePenalty(s);
  return list.slice().sort((x, y) => cost(x) - cost(y))[0];
}
function sheetAngles() {
  return ANGLES.filter((g) => rounds.filter((r) => usable(r.shots).some((s) => s.angle === g)).length >= 2);
}
function pickSheet(angle: Angle) {
  const picks: Sheet['picks'] = [];
  let ref: Shot | undefined;
  rounds.forEach((r, i) => {
    const s = bestShot(r, angle, ref);
    if (!s) return;
    ref ??= s;
    picks.push({ round: i, side: newSide(s) });
  });
  return picks;
}
function defaultLabels(picks: Sheet['picks']) {
  return picks.map((p, i) => {
    const r = rounds[p.round];
    if (r.isBefore) return 'BEFORE';
    return i === picks.length - 1 ? r.label : shortLabel(r);
  });
}
function initSheet() {
  const ang = sheetAngles();
  const angle = ang.includes('front') ? 'front' : ang[0] ?? 'front';
  const picks = pickSheet(angle);
  const n = Math.max(1, picks.length);
  sheet = { angle, picks, ...sheetShape(n, fin), showLabels: true, labels: defaultLabels(picks) };
  sheetSel = 0;
}
const sheetItem = (): F.Item => ({
  kind: 'sheet',
  angle: sheet!.angle,
  cells: sheet!.picks.slice(0, sheet!.cols * sheet!.rows).map((p) => p.side),
  labels: sheet!.labels,
  cols: sheet!.cols,
  rows: sheet!.rows,
  showLabels: sheet!.showLabels,
});

function showSheet() {
  const restore = setScreen('sheet');
  const s = sheet!;
  const n = s.cols * s.rows;
  sheetSel = Math.min(sheetSel, Math.max(0, s.picks.length - 1));
  app.replaceChildren(h(topBar(backBtn('目的に戻る'), '経過シート')), h(prog(2)));
  const wrap = h(`<div class="sheetwrap"><div class="sheet-l"></div><div class="sheet-r"></div></div>`);
  app.append(wrap);
  const L = $('.sheet-l', wrap), R = $('.sheet-r', wrap);
  L.append(h(`<div class="chips" id="angles">${sheetAngles().map((g) => `<button class="chip ${g === s.angle ? 'on' : ''}" data-g="${g}">${ANGLE_LABEL[g]}</button>`).join('')}</div>`));
  const pv = h(`<div class="sheetpv"></div>`);
  const item = sheetItem();
  const canvas = previewOf(item, 640);
  pv.append(canvas);
  // マスの枠（タップで選ぶ）
  const C = F.contentSize(fin);
  const grid = h(`<div class="cellgrid" style="grid-template-columns:repeat(${s.cols},1fr);grid-template-rows:repeat(${s.rows},1fr);bottom:${(C.bandH / fin.size.h) * 100}%"></div>`);
  for (let i = 0; i < n; i++) {
    const has = i < s.picks.length;
    grid.append(h(`<button class="cellhit ${i === sheetSel ? 'on' : ''} ${has ? '' : 'empty'}" data-i="${i}" aria-label="${i + 1}番目のマス"></button>`));
  }
  pv.append(grid);
  L.append(pv);
  // 選んだマスの写真の候補（その撮影回の写真を、同じ向きを先頭に並べる。タップで差し替え）
  const cur0 = s.picks[sheetSel];
  if (cur0) {
    const list = rounds[cur0.round].shots
      .slice()
      .sort((x, y) => (x.skip ? 2 : x.angle === s.angle ? 0 : 1) - (y.skip ? 2 : y.angle === s.angle ? 0 : 1) || poseDistance(x, cur0.side.shot) - poseDistance(y, cur0.side.shot));
    const cand = h(`<div class="cands"><div class="cands-h">${icon('swap', 14)}<b>${sheetSel + 1}番目のマス（${esc(shortLabel(rounds[cur0.round]))}）の写真</b><span class="note">押すと大きく見て差し替えられます</span></div><div class="cands-row"></div></div>`);
    const row = $('.cands-row', cand);
    for (const sh of list) {
      const b = h(`<button class="pick ${sh === cur0.side.shot ? 'on' : ''}" aria-pressed="${sh === cur0.side.shot}"><span>${shotLabel(sh)}</span></button>`);
      b.prepend(thumb(sh, 120));
      // 押すと大きく見る（となりのマスの写真と並べて比べ、「この写真にする」で差し替え）
      const nb = s.picks[sheetSel === 0 ? 1 : sheetSel - 1];
      b.onclick = () =>
        viewShots(list, list.indexOf(sh), {
          cur: cur0.side.shot,
          title: `${sheetSel + 1}番目のマス`,
          ref: nb ? { shot: nb.side.shot, label: `${(sheetSel === 0 ? 1 : sheetSel - 1) + 1}番目のマス` } : undefined,
          onPick: (x) => {
            cur0.side = newSide(x);
            showSheet();
          },
        });
      row.append(b);
    }
    L.append(cand);
  }
  if (s.picks.length > n) L.append(h(`<p class="note warnTxt">${s.picks.length - n}枚がシートに入りきっていません。列か行を増やしてください。</p>`));
  // 撮影回の帯（使う回の切り替え）
  const strip = h(`<div class="strip"></div>`);
  rounds.forEach((r, ri) => {
    const pi = s.picks.findIndex((p) => p.round === ri);
    const has = bestShot(r, s.angle) !== null;
    if (!r.shots.length) return;
    const b = h(`<button class="stripc ${pi >= 0 ? 'on' : ''}" ${has ? '' : 'disabled'} aria-pressed="${pi >= 0}"><span class="st">${pi >= 0 ? pi + 1 : ''}</span><small>${esc(shortLabel(r))}</small></button>`);
    const sh = pi >= 0 ? s.picks[pi].side.shot : bestShot(r, s.angle);
    if (sh) b.prepend(thumb(sh, 90));
    b.onclick = () => {
      if (pi >= 0) {
        s.picks.splice(pi, 1);
        s.labels.splice(pi, 1);
      } else {
        const ref = s.picks[0]?.side.shot;
        const shot = bestShot(r, s.angle, ref);
        if (!shot) return;
        // 撮影回の順に入れる
        let at = s.picks.findIndex((p) => p.round > ri);
        if (at < 0) at = s.picks.length;
        s.picks.splice(at, 0, { round: ri, side: newSide(shot) });
        s.labels.splice(at, 0, r.isBefore ? 'BEFORE' : shortLabel(r));
      }
      showSheet();
    };
    strip.append(b);
  });
  L.append(strip);
  // 右: 形・選んだマス・表記
  R.append(
    h(`<section class="card ctl"><h3 class="ctl-h">${icon('grid', 16)}形</h3>
      <div class="steps"><span class="step">列<b><button data-st="c,-1" aria-label="列を減らす">${icon('minus', 14)}</button><span>${s.cols}</span><button data-st="c,1" aria-label="列を増やす">${icon('plus', 14)}</button></b></span>
      <span class="step">行<b><button data-st="r,-1" aria-label="行を減らす">${icon('minus', 14)}</button><span>${s.rows}</span><button data-st="r,1" aria-label="行を増やす">${icon('plus', 14)}</button></b></span></div>
      <div class="chips">${[[4, 1], [2, 2], [3, 1], [2, 1], [3, 2]].map(([c, r]) => `<button class="chip ${c === s.cols && r === s.rows ? 'on' : ''}" data-pre="${c},${r}">${c}×${r}</button>`).join('')}</div></section>`),
  );
  const cur = s.picks[sheetSel];
  if (cur) {
    R.append(
      h(`<section class="card ctl"><h3 class="ctl-h">${icon('photos', 16)}${sheetSel + 1}番目のマス<span class="note">${esc(shortLabel(rounds[cur.round]))}</span></h3>
        <div class="chips">
          <button class="chip" data-mv="-1" ${sheetSel === 0 ? 'disabled' : ''} aria-label="前へ">${icon('left', 16)}前へ</button>
          <button class="chip" data-mv="1" ${sheetSel >= s.picks.length - 1 ? 'disabled' : ''} aria-label="後ろへ">後ろへ${icon('right', 16)}</button></div>
        <label class="fld"><span>このマスの時期ラベル</span><input id="lab" value="${esc(s.labels[sheetSel] ?? '')}" ${s.showLabels ? '' : 'disabled'}></label></section>`),
    );
  }
  R.append(
    h(`<section class="card ctl"><div class="rowx"><span>${icon('text', 16)}時期ラベル</span>${toggle('showlab', s.showLabels)}</div></section>`),
  );
  app.append(
    h(`<div class="foot row2"><button class="btn" id="next" ${s.picks.length ? '' : 'disabled'}>仕上げへ ${icon('chev', 18)}</button>
      <button class="btn ghost" id="adj" ${s.picks.length ? '' : 'disabled'}>${icon('sliders', 18)}調整</button></div>`),
  );

  $('#back').onclick = showMake;
  $$<HTMLButtonElement>('#angles .chip').forEach((b) => {
    b.onclick = () => {
      s.angle = b.dataset.g as Angle;
      s.picks = pickSheet(s.angle);
      s.labels = defaultLabels(s.picks);
      showSheet();
    };
  });
  $$<HTMLButtonElement>('.cellhit').forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.i);
      if (i < s.picks.length) {
        sheetSel = i;
        showSheet();
      }
    };
  });
  $$<HTMLButtonElement>('[data-st]').forEach((b) => {
    b.onclick = () => {
      const [w, d] = b.dataset.st!.split(',');
      if (w === 'c') s.cols = Math.min(6, Math.max(1, s.cols + Number(d)));
      else s.rows = Math.min(4, Math.max(1, s.rows + Number(d)));
      showSheet();
    };
  });
  $$<HTMLButtonElement>('[data-pre]').forEach((b) => {
    b.onclick = () => {
      [s.cols, s.rows] = b.dataset.pre!.split(',').map(Number);
      showSheet();
    };
  });
  $$<HTMLButtonElement>('[data-mv]').forEach((b) => {
    b.onclick = () => {
      const d = Number(b.dataset.mv), j = sheetSel + d;
      [s.picks[sheetSel], s.picks[j]] = [s.picks[j], s.picks[sheetSel]];
      [s.labels[sheetSel], s.labels[j]] = [s.labels[j], s.labels[sheetSel]];
      sheetSel = j;
      showSheet();
    };
  });
  const lab = document.querySelector<HTMLInputElement>('#lab');
  if (lab) {
    lab.onchange = () => {
      s.labels[sheetSel] = lab.value;
      showSheet();
    };
  }
  $('#showlab').onclick = () => {
    s.showLabels = !s.showLabels;
    showSheet();
  };
  $('#adj').onclick = () =>
    editItem(sheetItem(), showSheet);
  $('#next').onclick = showFinish;
  restore();
}

// =====================================================================
// 調整（src/editor.ts）
// =====================================================================
/**
 * 調整画面を開く。part は2段組みの段（0 = 上段・1 = 下段）、リール表紙の 0 = 背景・1 = 小窓。
 * 調整した写真は、item が指している状態（ペア・単体・経過シート）にそのまま戻す
 */
function editItem(item: F.Item, back: () => void, part = 0) {
  if (item.kind === 'multi') return;
  setScreen('edit');
  const k = F.cellsOf(item, fin, part);
  const before = wordFor('BEFORE');
  const aw = wordFor;
  let cells: Side[], labels: string[], title: string, angle: Angle, ppart: Part | null | undefined;
  let save: (cells: Side[]) => void;
  if (item.kind === 'pair' || item.kind === 'singles') {
    const pp = item.pair;
    cells = [pp.before, pp.after];
    labels = [before, aw(item.afterLabel)];
    title = ANGLE_LABEL[pp.angle] + (pp.part ? `・${PART_LABEL[pp.part]}` : '');
    angle = pp.angle;
    ppart = pp.part;
    save = (c) => ((pp.before = c[0]), (pp.after = c[1]));
  } else if (item.kind === 'stack') {
    const r = item.rows[part] ?? item.rows[0];
    const pp = r.pair;
    cells = [pp.before, pp.after];
    labels = [before, aw(r.afterLabel)];
    title = `${item.rows.length > 1 ? (part ? '下段' : '上段') + '・' : ''}${ANGLE_LABEL[pp.angle]}${pp.part ? `・${PART_LABEL[pp.part]}` : ''}`;
    angle = pp.angle;
    ppart = pp.part;
    save = (c) => ((pp.before = c[0]), (pp.after = c[1]));
  } else if (item.kind === 'reel') {
    const pp = item.pair;
    angle = pp.angle;
    if (part === 1) {
      cells = [pp.before, pp.after];
      labels = [before, aw(item.afterLabel)];
      title = `小窓・${ANGLE_LABEL[pp.angle]}`;
      ppart = pp.part;
      save = (c) => ((pp.before = c[0]), (pp.after = c[1]));
    } else {
      cells = [pp.after];
      labels = [''];
      title = `背景・${ANGLE_LABEL[pp.angle]}`;
      save = (c) => (pp.after = c[0]);
    }
  } else if (item.kind === 'single') {
    cells = [item.side];
    labels = [aw(item.label)];
    title = ANGLE_LABEL[item.angle];
    angle = item.angle;
    const sd = item.side;
    save = (c) => {
      const s = singles.find((x) => x.side === sd);
      if (s) s.side = c[0];
    };
  } else {
    cells = item.cells;
    labels = item.showLabels ? item.labels.map((l) => F.wordOf(fin.labelWord, l)) : item.cells.map(() => '');
    title = `経過シート ${item.cols}×${item.rows}`;
    angle = item.angle;
    save = (c) => c.forEach((x, i) => sheet && sheet.picks[i] && (sheet.picks[i].side = x));
  }
  openEditor(app, {
    title,
    sub: `${purposeDef(purpose).label} · ${fin.size.w}×${fin.size.h}`,
    // ① は位置・大きさ・傾きだけを出し、ほかは折りたたむ
    fold: ['eye', 'color', 'onion', 'auto'],
    angle,
    cells,
    labels,
    cols: k.cols,
    rows: k.rows,
    CW: k.CW,
    CH: k.CH,
    rule: k.rule,
    win: k.win,
    part: ppart,
    blurOn,
    colorMatch: settings.colorMatch,
    blurSize: settings.blurSize,
    // 枠線は仕上げで合成後に描く（調整画面では描かない）。表記は上で言葉を直したものをそのまま
    opts: (label) => ({ ...F.toOptions(fin, base(), label), afterLabel: label, border: null, labelWin: k.win }),
    setColorMatch: (v) => {
      settings.colorMatch = v;
      saveSettings(settings);
    },
    onCancel: back,
    onDone: (r) => {
      save(r.cells);
      blurOn = r.blurOn;
      back();
    },
  });
}

// =====================================================================
// 仕上げ
// =====================================================================
function items(): F.Item[] {
  if (kind === 'multi') {
    const entries = stockSel.map((id) => stock.find((e) => e.id === id)).filter((e): e is F.StockEntry => !!e);
    return entries.length ? [{ kind: 'multi', entries, cols: multiCols }] : [];
  }
  if (kind === 'stack') return stackGroups(pairs.filter((p) => p.use)).map(stackItem);
  if (kind === 'pair' || kind === 'singles' || kind === 'reel') return pairs.filter((p) => p.use).map(itemOfPair);
  if (kind === 'single') return singles.map((s) => ({ kind: 'single', side: s.side, angle: s.angle, label: rounds[s.round].label }));
  return sheet ? [sheetItem()] : [];
}
const backFromFinish = () => (kind === 'multi' ? showStock() : kind === 'single' ? showSingle() : kind === 'sheet' ? showSheet() : showSuggest());
let finIdx = 0;
let finTab = 'size';
let logoOk: Record<string, boolean> = {};
const FIN_TABS: [string, string, string][] = [
  ['size', 'size', 'サイズ'],
  ['label', 'text', '時期ラベル'],
  ['divider', 'lr', '並び'],
  ['heading', 'type', '見出し'],
  ['tags', 'layers', 'タグ'],
  ['doctor', 'photos', '医師'],
  ['border', 'frame', '枠'],
  ['logo', 'logo', 'ロゴ'],
  ['band', 'band', '帯'],
  ['text', 'type', 'テキスト'],
  ['bg', 'bg', '背景'],
];
const swatches = (cur: string, attr: string) =>
  `<div class="sw">${F.COLORS.map((c) => `<button class="swc ${c.toLowerCase() === cur.toLowerCase() ? 'on' : ''}" ${attr}="${c}" style="background:${c}" aria-label="色 ${c}"></button>`).join(
    '',
  )}<label class="swc pick" aria-label="ほかの色"><input type="color" ${attr}-in value="${cur}"></label></div>`;

async function showFinish() {
  const list = items();
  if (!list.length) return backFromFinish();
  finIdx = Math.min(finIdx, list.length - 1);
  if (screen !== 'finish') {
    const d = PF.activeDoctor();
    docImg = d ? await PF.photoImage(d) : null;
    await Promise.all(F.LOGO_SHAPES.map(async (s) => (logoOk[s.id] = !!(await F.loadLogo(BASE, s.id)))));
    await F.prepareLogo(BASE, fin.logo.shape);
  } else if (fin.logo.shape) await F.prepareLogo(BASE, fin.logo.shape);
  fetchAhead(list.flatMap(shotsOf));
  const restore = setScreen('finish');
  const changed = !finFrom || !F.sameFinish(fin, finFrom.settings);
  const outCount = list.length * (kind === 'singles' ? 2 : 1);
  app.replaceChildren(h(topBar(backBtn('写真の選択に戻る'), '仕上げ')), h(prog(4)));
  const wrap = h(`<div class="finwrap"><div class="fin-l"></div><div class="fin-r"></div></div>`);
  app.append(wrap);
  const L = $('.fin-l', wrap), R = $('.fin-r', wrap);
  L.append(
    h(`<div class="tplbar"><button class="tplsel" id="tplsel">${icon('layers', 16)}<b>${esc(finFrom?.name ?? 'カスタム')}</b>${changed ? '<small>● 変更あり</small>' : ''}${icon('chev', 14)}</button>
      <button class="ib ${changed ? 'acc' : ''}" id="save" aria-label="テンプレートとして保存">${icon('save', 20)}</button></div>`),
  );
  const pv = h(`<div class="finpv"></div>`);
  L.append(pv);
  if (list.length > 1 || true)
    L.append(
      h(`<div class="finnav"><button class="ib" data-nav="-1" ${finIdx ? '' : 'disabled'} aria-label="前の画像">${icon('left', 20)}</button>
        <span class="note">${finIdx + 1} / ${list.length}${kind === 'singles' ? '（2枚ずつ）' : ''}</span>
        <button class="ib" data-nav="1" ${finIdx < list.length - 1 ? '' : 'disabled'} aria-label="次の画像">${icon('right', 20)}</button>
        ${editParts(list[finIdx])
          .map((t, j) => `<button class="pill sm" data-adj="${j}">${icon('sliders', 14)}${t ? t + 'を' : ''}調整</button>`)
          .join('')}</div>`),
    );
  const drawPv = () => {
    pv.replaceChildren(previewOf(list[finIdx], 560));
    pv.classList.toggle('transparent', F.hasAlpha(fin));
  };
  drawPv();
  // ---- 各パネル ----
  const sizePanel = sizeChips(kind);
  const posL: [LabelPos, string][] = [['auto', '自動'], ['top-left', '左上'], ['top-right', '右上'], ['bottom-left', '左下'], ['bottom-right', '右下']];
  const nowAfter = rounds[afterIdx]?.label || 'AFTER';
  const labelOpen = labelMore;
  // 自由に書ける文字の欄。いま見ている画像に入る時期の分だけ出す（経過シートは前の画面でマスごとに書く）
  const cur = list[finIdx];
  const wordKeys: [string, string][] =
    cur.kind === 'single'
      ? [[cur.label, 'この写真の文字']]
      : cur.kind === 'pair' || cur.kind === 'singles' || cur.kind === 'reel'
        ? [['BEFORE', '術前の文字'], [cur.afterLabel, '術後の文字']]
        : cur.kind === 'stack'
          ? [['BEFORE', '術前の文字'], [cur.rows[0].afterLabel, '術後の文字']]
          : [];
  const wordInputs = wordKeys.length
    ? `<div class="two">${wordKeys.map(([k, t]) => `<label class="fld"><span>${t}</span><input data-own="${esc(k)}" value="${esc(wordFor(k))}" ${fin.labels ? '' : 'disabled'}></label>`).join('')}</div>
    <p class="note">自由に書けます。同じ時期の写真すべてに入り、空にすると元の言葉に戻ります。</p>`
    : cur.kind === 'sheet' ? '<p class="note">文字は、前の画面でマスごとに自由に書けます。</p>' : '';
  const labelPanel = `<div class="rowx"><span>写真に入れる</span>${toggle('labOn', fin.labels)}</div>
    ${wordInputs}
    <label class="slrow">${icon('text', 16)}<span>大きさ</span><input type="range" id="labSize" min="0.5" max="2" step="0.05" value="${fin.label.scale}"><small>${Math.round(fin.label.scale * 100)}%</small></label>
    ${F.viewWindow(fin) ? `<div class="sublab">下の高さ（投稿の帯に合わせる）</div><div class="chips"><button class="chip ${fin.label.edge !== 'photo' ? 'on' : ''}" data-ledge="band">帯の上</button><button class="chip ${fin.label.edge === 'photo' ? 'on' : ''}" data-ledge="photo">写真の下端</button></div>` : ''}
    <details class="more" id="labMore"${labelOpen ? ' open' : ''}><summary>言葉・形・色・位置・書体</summary><div class="morein">
    <div class="chips wrap">${F.allLabelWords().map((w) => `<button class="chip ${fin.labelWord === w.id ? 'on' : ''}" data-lw="${w.id}">${esc(F.wordOf(w.id, 'BEFORE') + ' / ' + F.wordOf(w.id, nowAfter))}</button>`).join('')}</div>
    <div class="chips"><button class="chip ${fin.label.shape !== 'pill' ? 'on' : ''}" data-lshape="text">文字だけ</button><button class="chip ${fin.label.shape === 'pill' ? 'on' : ''}" data-lshape="pill">文字の背景（角丸）</button></div>
    ${fin.label.shape === 'pill' ? `<div class="sublab">文字の背景の色</div>${swatches(fin.label.pillColor ?? '#111111', 'data-pillc')}` : ''}
    ${swatches(fin.label.color, 'data-labc')}
    <div class="chips wrap">${posL.map(([v, t]) => `<button class="chip ${fin.label.position === v ? 'on' : ''}" data-labp="${v}">${t}</button>`).join('')}</div>
    <div class="chips">${F.FONTS.map((f) => `<button class="chip ${fin.label.font === f.css ? 'on' : ''}" data-font="${f.id}" style="font-family:${f.css.replace(/"/g, '&quot;')}">${f.label}</button>`).join('')}</div></div></details>`;
  const borderPanel = `<label class="slrow">${icon('frame', 16)}<span>太さ</span><input type="range" id="bw" min="0" max="40" step="1" value="${fin.border.width}"><small>${fin.border.width}px</small></label>
    ${swatches(fin.border.color, 'data-bc')}`;
  const anyLogo = Object.values(logoOk).some(Boolean);
  const places: [F.Place, string][] = [['tr', '右上'], ['tl', '左上'], ['br', '右下'], ['bl', '左下'], ['bc', '下中央'], ['seam', 'ペアの境目'], ['c', '中央'], ['tile', '敷き詰め']];
  const logoPanel = `<div class="logos">${[['', 'なし', true] as const, ...F.LOGO_SHAPES.map((s) => [s.id, s.label, logoOk[s.id]] as const)]
    .map(([id, lab, ok]) => `<button class="logo ${(fin.logo.shape ?? '') === id ? 'on' : ''}" data-logo="${id}" ${ok ? '' : 'disabled'}>${esc(lab)}</button>`)
    .join('')}<button class="logo" data-addlogo>＋ 追加</button></div>
    ${anyLogo ? '' : '<p class="note">ロゴの素材がまだアプリに入っていません。素材が入ると、ここで形を選べます。</p>'}
    ${swatches(fin.logo.color, 'data-lc')}
    <div class="chips wrap">${places.map(([v, t]) => `<button class="chip ${fin.logo.place === v ? 'on' : ''}" data-place="${v}" ${fin.band.on ? 'disabled' : ''}>${t}</button>`).join('')}</div>
    ${fin.band.on ? '<p class="note">帯があるときは、ロゴは帯の中央に置きます。</p>' : ''}
    <label class="slrow">${icon('logo', 16)}<span>大きさ</span><input type="range" id="lsz" min="0.4" max="2.5" step="0.05" value="${fin.logo.scale}"><small>${Math.round(fin.logo.scale * 100)}%</small></label>
    <label class="slrow">${icon('logo', 16)}<span>濃さ</span><input type="range" id="lop" min="0.2" max="1" step="0.05" value="${fin.logo.opacity}"><small>${Math.round(fin.logo.opacity * 100)}%</small></label>`;
  const bandPanel = `<div class="rowx"><span>ロゴの帯を付ける</span><button class="chip tgl" id="bandOn" aria-pressed="${fin.band.on}">${fin.band.on ? '付ける' : '付けない'}</button></div>
    ${swatches(fin.band.color, 'data-bandc')}
    <label class="slrow">${icon('band', 16)}<span>高さ</span><input type="range" id="bandR" min="0.05" max="0.22" step="0.01" value="${fin.band.ratio}"><small>${Math.round(fin.band.ratio * 100)}%</small></label>`;
  // 術式マスタに当たった術式の正式名・サブタイトルを、文字の候補として出す
  const textCands = [...new Set(procRows().flatMap((r) => [r.name, r.subtitle]).filter(Boolean))];
  const allNames = procRows().map((r) => r.name).join('＋');
  if (allNames && procRows().length > 1) textCands.unshift(allNames);
  const tpos: [F.TextPos, string][] = [['top', '上'], ['bottom', '下'], ['tl', '左上'], ['tr', '右上'], ['bl', '左下'], ['br', '右下']];
  const textPanel = `${fin.texts
    .map(
      (t, i) => `<div class="txt" data-ti="${i}"><div class="rowx"><input class="ti" value="${esc(t.text)}" placeholder="術式名・院名など" aria-label="テキスト"><button class="ib sm" data-tdel aria-label="このテキストを消す">${icon('trash', 16)}</button></div>
      ${textCands.length ? `<div class="chips wrap cand">${textCands.map((c, k) => `<button class="chip sm" data-tcand="${k}">${esc(c)}</button>`).join('')}</div>` : ''}
      <label class="slrow">${icon('type', 16)}<span>大きさ</span><input type="range" class="tsz" min="2" max="10" step="0.25" value="${t.size}"><small>${t.size}</small></label>
      ${swatches(t.color, 'data-tc')}
      <div class="chips wrap">${tpos.map(([v, l]) => `<button class="chip ${t.pos === v ? 'on' : ''}" data-tpos="${v}">${l}</button>`).join('')}</div></div>`,
    )
    .join('')}<button class="chip" id="tadd" ${fin.texts.length >= 3 ? 'disabled' : ''}>${icon('plus', 16)}テキストを追加</button>`;
  const trans = fin.bg === 'transparent';
  const lvl = fin.bg === 'photo' ? 0 : fin.bgLevel;
  const bgPanel = `<label class="slrow">${icon('bg', 16)}<span>背景の黒さ</span><input type="range" id="bgLv" min="0" max="100" step="1" value="${lvl}" ${trans ? 'disabled' : ''}><small>${lvl}</small></label>
    <p class="note">0 は写真のまま、100 は黒幕を真っ黒に（髪まで黒く沈むときは下げる）。</p>
    <div class="rowx"><span>透過（PNG）</span><button class="chip tgl" id="bgTr" aria-pressed="${trans}">${trans ? '透過にする' : 'しない'}</button></div>
    <p class="note">透過にすると人物の輪郭で切り抜き、PNG で書き出します。</p>
    <div class="sublab">目隠し（目元）</div>
    <div class="chips"><button class="chip ${fin.mask !== 'mosaic' ? 'on' : ''}" data-mask="ellipse">目ごとのぼかし</button><button class="chip ${fin.mask === 'mosaic' ? 'on' : ''}" data-mask="mosaic">四角いモザイク</button></div>
    <p class="note">目隠しを入れるかどうか・楕円の大きさと縦横比は、調整の画面の「目元」で決めます。</p>`;
  const divPanel = `<label class="slrow">${icon('lr', 16)}<span>写真の隙間</span><input type="range" id="gap" min="0" max="48" step="1" value="${fin.divider.gap}"><small>${fin.divider.gap}px</small></label>
    ${fin.divider.gap ? `<div class="sublab">隙間の色</div>${swatches(fin.divider.color, 'data-gapc')}<div class="chips"><button class="chip ${fin.divider.color === 'transparent' ? 'on' : ''}" data-gapc="transparent" aria-pressed="${fin.divider.color === 'transparent'}">透過（PNG）</button></div><p class="note">透過にすると隙間だけ透明になり、PNG で書き出します。</p>` : ''}
    <div class="rowx"><span>間に矢印（▶）</span><button class="chip tgl" id="arrOn" aria-pressed="${fin.divider.arrow}">${fin.divider.arrow ? '入れる' : '入れない'}</button></div>
    ${fin.divider.arrow ? `<div class="sublab">矢印の色</div>${swatches(fin.divider.arrowColor, 'data-arrc')}` : ''}
    ${kind === 'stack' ? `<p class="note">2段組みの上下の段の間も、この隙間になります。</p>` : ''}`;
  const hd = fin.heading;
  const hstyles: [F.Heading['style'], string][] = [['plain', '文字だけ'], ['box', '箱に入れる'], ['vertical', '縦書き']];
  const headingPanel = `<input class="hl" data-hl="0" value="${esc(hd.lines[0] ?? '')}" placeholder="1行目（例: 鼻先がシュッと）" aria-label="見出し 1行目">
    ${swatches(hd.colors[0] ?? '#ffffff', 'data-hc0')}
    <input class="hl" data-hl="1" value="${esc(hd.lines[1] ?? '')}" placeholder="2行目・強調（例: 鼻尖形成＋鼻中隔延長）" aria-label="見出し 2行目">
    ${swatches(hd.colors[1] ?? '#e5b567', 'data-hc1')}
    ${textCands.length ? `<div class="chips wrap cand">${textCands.map((c, k) => `<button class="chip sm" data-hcand="${k}">${esc(c)}</button>`).join('')}</div>` : ''}
    <div class="chips">${hstyles.map(([v, t]) => `<button class="chip ${hd.style === v ? 'on' : ''}" data-hst="${v}">${t}</button>`).join('')}</div>
    <label class="slrow">${icon('type', 16)}<span>大きさ</span><input type="range" id="hsz" min="2.5" max="9" step="0.25" value="${hd.size}"><small>${hd.size}</small></label>
    <div class="rowx"><span>写真の上に見出しの帯</span><button class="chip tgl" id="hband" aria-pressed="${hd.band}">${hd.band ? '取る' : '重ねる'}</button></div>
    ${hd.band || hd.style === 'box' ? `<div class="sublab">${hd.band ? '帯' : '箱'}の色</div>${swatches(hd.bandColor, 'data-hbc')}` : ''}
    ${hd.band ? `<label class="slrow">${icon('band', 16)}<span>帯の高さ</span><input type="range" id="hbr" min="0.08" max="0.3" step="0.01" value="${hd.bandRatio}"><small>${Math.round(hd.bandRatio * 100)}%</small></label>` : ''}
    <div class="chips">${F.FONTS.map((f) => `<button class="chip ${hd.font === f.css ? 'on' : ''}" data-hfont="${f.id}" style="font-family:${f.css.replace(/"/g, '&quot;')}">${f.label}</button>`).join('')}</div>
    ${kind === 'reel' ? `<div class="rowx"><span>小さい比較ペアを載せる</span>${toggle('inset', reelInsetOn)}</div>` : ''}`;
  const tagCands = [...new Set(procRows().map((r) => r.name).filter(Boolean))];
  const tagsPanel = `<textarea id="tagsIn" rows="2" placeholder="術式名などを、改行か「、」で区切って" aria-label="タグ">${esc(fin.tags.items.join('\n'))}</textarea>
    ${tagCands.length ? `<div class="chips wrap cand">${tagCands.map((c, k) => `<button class="chip sm" data-tgc="${k}">${fin.tags.items.includes(c) ? icon('check', 12) : icon('plus', 12)}${esc(c)}</button>`).join('')}</div>` : ''}
    <div class="chips"><button class="chip ${fin.tags.style === 'outline' ? 'on' : ''}" data-tst="outline">線</button><button class="chip ${fin.tags.style === 'fill' ? 'on' : ''}" data-tst="fill">塗り</button></div>
    ${swatches(fin.tags.color, 'data-tgcol')}
    <label class="slrow">${icon('type', 16)}<span>大きさ</span><input type="range" id="tgsz" min="1.6" max="4" step="0.1" value="${fin.tags.size}"><small>${fin.tags.size}</small></label>`;
  const dr = PF.activeDoctor();
  const doctorPanel = `<div class="rowx"><span>医師の宣材を載せる</span>${toggle('docOn', fin.doctor.on, !dr)}</div>
    ${
      dr
        ? `<p class="note">${esc(dr.title ? dr.title + ' ' : '')}${esc(dr.name)}${dr.photo ? '' : '（宣材写真なし。名前だけ載せます）'}</p>
      <div class="chips"><button class="chip ${fin.doctor.place === 'bl' ? 'on' : ''}" data-dpl="bl">左下</button><button class="chip ${fin.doctor.place === 'br' ? 'on' : ''}" data-dpl="br">右下</button></div>`
        : '<p class="note">医師がまだ選ばれていません。</p>'
    }
    <button class="chip" id="docSet">${icon('photos', 16)}医師・宣材写真を選ぶ</button>`;
  const panels: Record<string, string> = {
    size: sizePanel,
    label: labelPanel,
    divider: divPanel,
    heading: headingPanel,
    tags: tagsPanel,
    doctor: doctorPanel,
    border: borderPanel,
    logo: logoPanel,
    band: bandPanel,
    text: textPanel,
    bg: bgPanel,
  };
  // 目的に要る道具だけ出す（「すべての道具」で全部）
  const want = purposeDef(purpose).tabs;
  // 普段使わない道具は「ほかの道具」に折りたたむ（下のタブにも出さない）
  const rare = purposeDef(purpose).rare ?? [];
  const tabs = FIN_TABS.filter(([id]) => (allTools || want.includes(id)) && !rare.includes(id));
  const rareTabs = FIN_TABS.filter(([id]) => (allTools || want.includes(id)) && rare.includes(id));
  if (!tabs.some(([id]) => id === finTab) && !rareTabs.some(([id]) => id === finTab)) finTab = tabs[0][0];
  const side = h(`<div class="finside"></div>`);
  const sec = ([id, ic, lab]: [string, string, string]) => `<section class="finp ${finTab === id ? 'on' : ''}" data-p="${id}"><h3 class="finp-h">${icon(ic, 16)}${lab}</h3>${panels[id]}</section>`;
  tabs.forEach((t) => side.append(h(sec(t))));
  if (rareTabs.length)
    side.append(
      h(`<details class="more finmore" id="finMore"${rareOpen || rareTabs.some(([id]) => id === finTab) ? ' open' : ''}><summary>ほかの道具（${rareTabs.map(([, , l]) => l).join('・')}）</summary>${rareTabs.map(sec).join('')}</details>`),
    );
  side.append(
    h(`<button class="chip alltools" id="allTools" aria-pressed="${allTools}">${icon('grid', 16)}${allTools ? `「${esc(purposeDef(purpose).label)}」の道具だけにする` : 'すべての道具を出す'}</button>`),
  );
  R.append(side);
  R.append(
    h(`<nav class="fintabs">${tabs.map(([id, ic, lab]) => `<button class="fintab ${finTab === id ? 'on' : ''}" data-tab="${id}">${icon(ic, 22)}<span>${lab}</span></button>`).join('')}</nav>`),
  );
  app.append(h(`<div class="foot"><button class="btn" id="next">${icon('share', 18)}書き出しへ（${outCount}枚）</button></div>`));

  // ---- 操作 ----
  const update = () => showFinish();
  $('#back').onclick = backFromFinish;
  $$<HTMLButtonElement>('[data-nav]').forEach((b) => (b.onclick = () => ((finIdx += Number(b.dataset.nav)), update())));
  $$<HTMLButtonElement>('[data-adj]').forEach((b) => (b.onclick = () => editItem(list[finIdx], showFinish, Number(b.dataset.adj))));
  $$<HTMLButtonElement>('.fintab').forEach((b) => {
    b.onclick = () => {
      finTab = b.dataset.tab!;
      $$('.fintab').forEach((x) => x.classList.toggle('on', x === b));
      $$('.finp').forEach((x) => x.classList.toggle('on', x.dataset.p === finTab));
    };
  });
  {
    // タブが横にはみ出すとき：選んでいるタブを見える位置に出し、右端に続きがあることを示す（最後まで送ったら消す）
    const bar = $('.fintabs');
    const more = () => bar.classList.toggle('more', bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 4);
    $('.fintab.on', bar)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    bar.addEventListener('scroll', more, { passive: true });
    requestAnimationFrame(more);
  }
  $$<HTMLElement>('.finp').forEach((p) => p.addEventListener('pointerdown', () => (finTab = p.dataset.p!)));
  document.querySelector<HTMLDetailsElement>('#labMore')?.addEventListener('toggle', (e) => (labelMore = (e.target as HTMLDetailsElement).open));
  document.querySelector<HTMLDetailsElement>('#finMore')?.addEventListener('toggle', (e) => (rareOpen = (e.target as HTMLDetailsElement).open));
  const bindColor = (attr: string, set: (c: string) => void) => {
    $$<HTMLButtonElement>(`[${attr}]`).forEach((b) => (b.onclick = () => (set(b.getAttribute(attr)!), update())));
    $$<HTMLInputElement>(`[${attr}-in]`).forEach((i) => (i.onchange = () => (set(i.value), update())));
  };
  $$<HTMLButtonElement>('[data-size]').forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.size!;
      const p = F.SIZE_PRESETS.find((x) => x.id === id);
      fin.size = p ? { w: p.w, h: p.h, preset: id } : { ...fin.size, preset: 'custom' };
      update();
    };
  });
  const sw = document.querySelector<HTMLInputElement>('#sw'), shh = document.querySelector<HTMLInputElement>('#shh');
  const setWH = () => {
    const w = Math.min(4000, Math.max(100, Number(sw!.value) || fin.size.w));
    const hh = Math.min(4000, Math.max(100, Number(shh!.value) || fin.size.h));
    fin.size = { w, h: hh, preset: 'custom' };
    update();
  };
  if (sw && shh) sw.onchange = shh.onchange = setWH;
  const on = (sel: string, f: () => void) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (el) el.onclick = f;
  };
  const each = (sel: string, f: (b: HTMLButtonElement) => void) => $$<HTMLButtonElement>(sel).forEach((b) => (b.onclick = () => (f(b), update())));
  on('#labOn', () => ((fin.labels = !fin.labels), update()));
  on('#allTools', () => ((allTools = !allTools), update()));
  // 言葉の組を選び直したら、自由に書いた文字はやめて、選んだ言葉にする
  each('[data-lw]', (b) => ((fin.labelWord = b.dataset.lw as F.LabelWord), (ownWords = {})));
  $$<HTMLInputElement>('[data-own]').forEach((el) => {
    const k = el.dataset.own!;
    const set = () => {
      const v = el.value.trim();
      if (v && v !== F.wordOf(fin.labelWord, k)) ownWords[k] = v;
      else delete ownWords[k];
    };
    el.oninput = () => (set(), drawPv());
    el.onchange = () => (set(), update());
  });
  each('[data-lshape]', (b) => (fin.label.shape = b.dataset.lshape as 'text' | 'pill'));
  // 背景・目隠し
  const bgLv = document.querySelector<HTMLInputElement>('#bgLv');
  if (bgLv) {
    bgLv.oninput = () => {
      fin.bgLevel = Number(bgLv.value);
      fin.bg = fin.bgLevel > 0 ? 'black' : 'photo';
      (bgLv.nextElementSibling as HTMLElement).textContent = bgLv.value;
      drawPv();
    };
    bgLv.onchange = update;
  }
  on('#bgTr', () => ((fin.bg = fin.bg === 'transparent' ? (fin.bgLevel > 0 ? 'black' : 'photo') : 'transparent'), update()));
  each('[data-mask]', (b) => (fin.mask = b.dataset.mask as 'ellipse' | 'mosaic'));
  // 並び
  on('#arrOn', () => ((fin.divider.arrow = !fin.divider.arrow), update()));
  // 見出し
  $$<HTMLInputElement>('.hl').forEach((el) => {
    const n = Number(el.dataset.hl);
    el.oninput = () => ((fin.heading.lines[n] = el.value), drawPv());
    el.onchange = () => ((fin.heading.lines[n] = el.value), update());
  });
  let hFocus = 0;
  $$<HTMLInputElement>('.hl').forEach((el) => el.addEventListener('focus', () => (hFocus = Number(el.dataset.hl))));
  $$<HTMLButtonElement>('[data-hcand]').forEach(
    (b) =>
      (b.onpointerdown = (e) => {
        // 入力欄のフォーカスを外さずに、いま触っていた行へ入れる
        e.preventDefault();
        fin.heading.lines[hFocus] = textCands[Number(b.dataset.hcand)];
        update();
      }),
  );
  each('[data-hst]', (b) => (fin.heading.style = b.dataset.hst as F.Heading['style']));
  each('[data-hfont]', (b) => (fin.heading.font = F.FONTS.find((f) => f.id === b.dataset.hfont)!.css));
  on('#hband', () => ((fin.heading.band = !fin.heading.band), update()));
  on('#inset', () => ((reelInsetOn = !reelInsetOn), update()));
  // タグ
  const tagsIn = document.querySelector<HTMLTextAreaElement>('#tagsIn');
  if (tagsIn) {
    const parse = () => tagsIn.value.split(/[\n、,]/).map((x) => x.trim()).filter(Boolean);
    tagsIn.oninput = () => ((fin.tags.items = parse()), drawPv());
    tagsIn.onchange = () => ((fin.tags.items = parse()), update());
  }
  each('[data-tgc]', (b) => {
    const t = tagCands[Number(b.dataset.tgc)];
    fin.tags.items = fin.tags.items.includes(t) ? fin.tags.items.filter((x) => x !== t) : [...fin.tags.items, t];
  });
  each('[data-tst]', (b) => (fin.tags.style = b.dataset.tst as 'outline' | 'fill'));
  // 医師
  on('#docOn', () => ((fin.doctor.on = !fin.doctor.on), update()));
  each('[data-dpl]', (b) => (fin.doctor.place = b.dataset.dpl as 'bl' | 'br'));
  on('#docSet', () => showProfiles(() => ((screen = ''), void showFinish())));
  const range = (id: string, set: (v: number) => void) => {
    const el = document.querySelector<HTMLInputElement>(`#${id}`);
    if (!el) return;
    el.oninput = () => {
      set(Number(el.value));
      drawPv();
    };
    el.onchange = update;
  };
  range('labSize', (v) => (fin.label.scale = v));
  bindColor('data-pillc', (c) => (fin.label.pillColor = c));
  range('gap', (v) => (fin.divider.gap = v));
  bindColor('data-gapc', (c) => (fin.divider.color = c));
  bindColor('data-arrc', (c) => (fin.divider.arrowColor = c));
  bindColor('data-hc0', (c) => (fin.heading.colors[0] = c));
  bindColor('data-hc1', (c) => (fin.heading.colors[1] = c));
  bindColor('data-hbc', (c) => (fin.heading.bandColor = c));
  range('hsz', (v) => (fin.heading.size = v));
  range('hbr', (v) => (fin.heading.bandRatio = v));
  bindColor('data-tgcol', (c) => (fin.tags.color = c));
  range('tgsz', (v) => (fin.tags.size = v));
  bindColor('data-labc', (c) => (fin.label.color = c));
  $$<HTMLButtonElement>('[data-labp]').forEach((b) => (b.onclick = () => ((fin.label.position = b.dataset.labp as LabelPos), update())));
  $$<HTMLButtonElement>('[data-ledge]').forEach((b) => (b.onclick = () => ((fin.label.edge = b.dataset.ledge as 'band' | 'photo'), update())));
  $$<HTMLButtonElement>('[data-font]').forEach((b) => (b.onclick = () => ((fin.label.font = F.FONTS.find((f) => f.id === b.dataset.font)!.css), update())));
  range('bw', (v) => (fin.border.width = v));
  bindColor('data-bc', (c) => (fin.border.color = c));
  $$<HTMLButtonElement>('[data-addlogo]').forEach(
    (b) =>
      (b.onclick = async () => {
        const s = await pickLogoFile();
        if (!s) return;
        logoOk[s.id] = true;
        fin.logo.shape = s.id;
        await F.prepareLogo(BASE, s.id);
        update();
      }),
  );
  $$<HTMLButtonElement>('[data-logo]').forEach((b) => (b.onclick = () => ((fin.logo.shape = b.dataset.logo || null), update())));
  bindColor('data-lc', (c) => (fin.logo.color = c));
  $$<HTMLButtonElement>('[data-place]').forEach((b) => (b.onclick = () => ((fin.logo.place = b.dataset.place as F.Place), update())));
  range('lsz', (v) => (fin.logo.scale = v));
  range('lop', (v) => (fin.logo.opacity = v));
  on('#bandOn', () => ((fin.band.on = !fin.band.on), update()));
  bindColor('data-bandc', (c) => (fin.band.color = c));
  range('bandR', (v) => (fin.band.ratio = v));
  $$<HTMLElement>('.txt').forEach((el) => {
    const t = fin.texts[Number(el.dataset.ti)];
    const ti = $<HTMLInputElement>('.ti', el);
    ti.oninput = () => ((t.text = ti.value), drawPv());
    ti.onchange = update;
    $$<HTMLButtonElement>('[data-tcand]', el).forEach((b) => (b.onclick = () => ((t.text = textCands[Number(b.dataset.tcand)]), update())));
    $('[data-tdel]', el).onclick = () => (fin.texts.splice(fin.texts.indexOf(t), 1), update());
    const tsz = $<HTMLInputElement>('.tsz', el);
    tsz.oninput = () => ((t.size = Number(tsz.value)), drawPv());
    tsz.onchange = update;
    $$<HTMLButtonElement>('[data-tc]', el).forEach((b) => (b.onclick = () => ((t.color = b.dataset.tc!), update())));
    $$<HTMLInputElement>('[data-tc-in]', el).forEach((i) => (i.onchange = () => ((t.color = i.value), update())));
    $$<HTMLButtonElement>('[data-tpos]', el).forEach((b) => (b.onclick = () => ((t.pos = b.dataset.tpos as F.TextPos), update())));
  });
  on('#tadd', () => {
    const rows = procRows();
    fin.texts.push({ text: rows.length ? rows.map((r) => r.name).join('＋') : patient?.procedures ? patient.procedures.replace(/_/g, ' ') : '', size: 4.5, color: '#ffffff', pos: 'top' });
    update();
  });
  $('#tplsel').onclick = pickTemplate;
  $('#save').onclick = saveTemplateSheet;
  $('#next').onclick = doExport;
  restore();
}
type LabelPos = F.FinishSettings['label']['position'];

function pickTemplate() {
  const ov = h(`<div class="overlay sheet-wrap"><div class="sheet" role="dialog" aria-label="テンプレート">
    <div class="grab"></div><div class="sheet-h"><b>テンプレート</b><button class="ib" id="close" aria-label="閉じる">${icon('close')}</button></div>
    <div class="tpllist"></div><button class="btn ghost" id="manage">${icon('layers', 18)}テンプレートを管理</button></div></div>`);
  const box = $('.tpllist', ov);
  templates.forEach((t) => {
    const b = h(`<button class="tplrow ${finFrom?.id === t.id ? 'on' : ''}"><span class="tplthumb"></span><span class="tplrow-t"><b>${esc(t.name)}</b><small>${esc(F.summary(t.settings))}</small></span>
      ${t.defaultFor.includes(kind) ? `<span class="star on">${icon('star', 16)}</span>` : ''}</button>`);
    $('.tplthumb', b).append(schematic(t.settings, 56));
    b.onclick = () => {
      fin = F.cloneFinish(t.settings);
      finFrom = t;
      ov.remove();
      showFinish();
    };
    box.append(b);
  });
  $('#close', ov).onclick = () => ov.remove();
  $('#manage', ov).onclick = () => (ov.remove(), showTemplates(showFinish));
  ov.onclick = (e) => e.target === ov && ov.remove();
  document.body.append(ov);
}

function saveTemplateSheet() {
  const ov = h(`<div class="overlay sheet-wrap"><div class="sheet" role="dialog" aria-label="テンプレートを保存">
    <div class="grab"></div><div class="sheet-h"><b>テンプレートを保存</b><button class="ib" id="close" aria-label="閉じる">${icon('close')}</button></div>
    <label class="fld"><span>名前</span><input id="tname" value="${esc(finFrom ? finFrom.name + '（新）' : '新しいテンプレート')}"></label>
    <p class="note">${esc(F.summary(fin))}</p>
    <button class="btn" id="asNew">新しく保存</button>
    ${finFrom ? `<button class="btn ghost" id="over">「${esc(finFrom.name)}」に上書き</button>` : ''}
    <p class="note">${icon('lock', 14)}テンプレートはこの端末に保存されます。</p></div></div>`);
  document.body.append(ov);
  const close = () => ov.remove();
  $('#close', ov).onclick = close;
  ov.onclick = (e) => e.target === ov && close();
  $('#asNew', ov).onclick = () => {
    const t: F.Template = { id: F.newId(), name: $<HTMLInputElement>('#tname', ov).value.trim() || '新しいテンプレート', settings: F.cloneFinish(fin), defaultFor: [] };
    templates.push(t);
    F.saveTemplates(templates);
    finFrom = t;
    close();
    toast(`「${t.name}」を保存しました`);
    showFinish();
  };
  const over = document.querySelector<HTMLButtonElement>('#over');
  if (over && finFrom)
    over.onclick = () => {
      finFrom!.settings = F.cloneFinish(fin);
      const name = $<HTMLInputElement>('#tname', ov).value.trim();
      if (name && !name.endsWith('（新）')) finFrom!.name = name;
      F.saveTemplates(templates);
      close();
      toast(`「${finFrom!.name}」に上書きしました`);
      showFinish();
    };
}

/** テンプレートの見本（写真なしの模式図） */
function schematic(f: F.FinishSettings, max: number) {
  const k = max / Math.max(f.size.w, f.size.h);
  const W = Math.round(f.size.w * k), H = Math.round(f.size.h * k);
  const c = document.createElement('canvas');
  c.width = W * 2;
  c.height = H * 2;
  c.style.width = `${W}px`;
  c.style.height = `${H}px`;
  const g = c.getContext('2d')!;
  g.scale(2, 2);
  g.fillStyle = f.bg === 'transparent' ? '#3a3d44' : '#000';
  g.fillRect(0, 0, W, H);
  const bh = f.band.on ? H * f.band.ratio : 0;
  g.fillStyle = '#5c6069';
  g.fillRect(W * 0.06, H * 0.1, W * 0.4, (H - bh) * 0.8);
  g.fillStyle = '#73787f';
  g.fillRect(W * 0.54, H * 0.1, W * 0.4, (H - bh) * 0.8);
  if (bh) {
    g.fillStyle = f.band.color;
    g.fillRect(0, H - bh, W, bh);
  }
  if (f.border.width) {
    g.strokeStyle = f.border.color;
    g.lineWidth = 1;
    g.strokeRect(0.5, 0.5, W - 1, H - 1);
  }
  return c;
}

// =====================================================================
// 書き出し
// =====================================================================
async function doExport() {
  const list = items();
  const ov = h(`<div class="overlay"><div class="box has-x"><button class="ib box-x" id="xcancel" aria-label="書き出しを取り消す">${icon('close')}</button><p id="msg">高画質で書き出し中…</p><div class="progress"><div></div></div><p class="note">間違えたときは右上の ✕ で取り消せます</p></div></div>`);
  document.body.append(ov);
  // ✕ で取り消す（作りかけの画像は捨てて、仕上げの画面に残る）
  let cancelled = false;
  const CANCEL = new Error('cancel');
  $('#xcancel', ov).onclick = () => {
    cancelled = true;
    ov.remove();
    toast('書き出しを取り消しました');
  };
  const check = () => {
    if (cancelled) throw CANCEL;
  };
  await new Promise((r) => setTimeout(r, 60));
  if (cancelled) return;
  // ファイル名: カルテ番号_時期_角度（例: 99001_Before→3M_正面.jpg / 99001_3M_斜め左.jpg / 99001_経過_正面.jpg）
  const ANGLE_FILE: Record<Angle, string> = { front: '正面', obliqueL: '斜め左', obliqueR: '斜め右', profileL: '横左', profileR: '横右', aori: 'あおり' };
  const safe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '-');
  const who = safe(patient?.karte || '写真');
  // 時期は撮影回のフォルダ名（Before・1M・3M など）をそのまま使う
  const roundName = (label: string) => rounds.find((r) => r.label === label)?.name ?? label.replace(/^AFTER /, '');
  const beforeName = rounds[beforeIdx()]?.name ?? 'Before';
  const usedNames = new Map<string, number>();
  const nameOf = (it: F.Item, j: number) => {
    if (it.kind === 'multi') {
      const stem = `複数症例_${it.entries.length}件`;
      const k = (usedNames.get(stem) ?? 0) + 1;
      usedNames.set(stem, k);
      return k > 1 ? `${stem}_${k}` : stem;
    }
    const ag = it.kind === 'pair' || it.kind === 'singles' || it.kind === 'reel' ? it.pair.angle : it.kind === 'stack' ? it.rows[0].pair.angle : it.angle;
    const angle = ANGLE_FILE[ag];
    const when =
      it.kind === 'pair'
        ? `${beforeName}→${roundName(it.afterLabel)}`
        : it.kind === 'stack'
          ? `2段_${beforeName}→${roundName(it.rows[0].afterLabel)}`
          : it.kind === 'reel'
            ? `リール_${roundName(it.afterLabel)}`
        : it.kind === 'singles'
          ? j
            ? roundName(it.afterLabel)
            : beforeName
          : it.kind === 'single'
            ? roundName(it.label)
            : '経過';
    const stem = `${who}_${safe(when)}_${angle}`;
    const k = (usedNames.get(stem) ?? 0) + 1; // 同じ名前が続くときだけ _2, _3 を付ける
    usedNames.set(stem, k);
    return k > 1 ? `${stem}_${k}` : stem;
  };
  const type = F.hasAlpha(fin) ? 'image/png' : 'image/jpeg';
  const ext = type === 'image/png' ? 'png' : 'jpg';
  const files: { file: File; prev: HTMLCanvasElement }[] = [];
  const used = [...new Set(list.flatMap(shotsOf))];
  try {
    await F.prepareLogo(BASE, fin.logo.shape);
    // Dropbox の写真は、書き出す分だけ元サイズをダウンロードする
    check();
    await withFull(used, (t) => (check(), ($('#msg', ov).textContent = t)), async () => {
    for (const [n, it] of list.entries()) {
      check();
      $('#msg', ov).textContent = `高画質で書き出し中… ${n + 1} / ${list.length}`;
      await tick();
      check();
      const outs = F.renderItem(it, fin, base(), 1);
      for (const [j, c] of outs.entries()) {
        const file = await toFile(c, `${nameOf(it, j)}.${ext}`, type);
        check();
        const k = 96 / Math.max(c.width, c.height);
        const pv = document.createElement('canvas');
        pv.width = Math.round(c.width * k);
        pv.height = Math.round(c.height * k);
        pv.getContext('2d')!.drawImage(c, 0, 0, pv.width, pv.height);
        files.push({ file, prev: pv });
      }
    }
    });
  } catch (e) {
    if (cancelled) return;
    console.error(e);
    ov.remove();
    alert('書き出しに失敗しました。もう一度お試しください。');
    return;
  }
  if (cancelled) return;
  ov.remove();
  const desc = `${list.length}件 · ${fin.size.w}×${fin.size.h}${finFrom ? ' · ' + finFrom.name : ''}`;
  made.unshift({ kind, desc, at: dateLabel(new Date().toISOString()) });
  if (patient) pushRecent(patient, F.MAKE_LABEL[kind]);
  showExport(files, createdInfo(used));
}

/** 作成済みに保存するときの行き先。保存できないとき（端末の写真・複数症例）は理由の文 */
type SaveTo = { p: dbx.Patient; rounds: string[]; what: string } | string;
function createdInfo(used: Shot[]): SaveTo {
  // 複数症例には別の患者の写真も入るので、1人の患者のフォルダには入れない
  if (kind === 'multi') return '複数症例の画像は、Dropbox には保存できません（患者ごとに分けて保存するため）。';
  if (!patient || !roundSessions.length) return '';
  const rs = rounds.filter((r) => r.shots.some((s) => used.includes(s)));
  const after = rs.filter((r) => !r.isBefore);
  return { p: patient, rounds: (after.length ? after : rs).map((r) => r.name), what: purposeDef(purpose).label };
}

/** 書き出しに使う写真（元サイズを読む分） */
function shotsOf(it: F.Item): Shot[] {
  switch (it.kind) {
    case 'pair':
    case 'singles':
    case 'reel':
      return [it.pair.before.shot, it.pair.after.shot];
    case 'stack':
      return it.rows.flatMap((r) => [r.pair.before.shot, r.pair.after.shot]);
    case 'single':
      return [it.side.shot];
    case 'sheet':
      return it.cells.map((c) => c.shot);
    case 'multi':
      return [];
  }
}
/** 元サイズの写真を読んでから fn を実行し、終わったら手放す */
async function withFull<T>(used: Shot[], msg: (t: string) => void, fn: () => Promise<T> | T): Promise<T> {
  try {
    await loadFull(used, (f, s) => loadPhoto(f, 3200, s.rot ?? 0), (_, s) => s.fetchFull && msg(`元サイズの写真を読み込み中…（${s.name}）`));
    return await fn();
  } finally {
    for (const s of used) s.full = undefined;
  }
}

/** 仕上げた比較ペアの写真部分を、複数症例のストックに入れる（アプリを閉じると消える） */
async function addToStock() {
  const list = items().filter((it) => it.kind === 'pair' || it.kind === 'stack');
  if (!list.length) return;
  const ov = h(`<div class="overlay"><div class="box"><p id="msg">ストックに入れています…</p></div></div>`);
  document.body.append(ov);
  await tick();
  const names = procRows().map((r) => r.name).join('＋') || (patient?.procedures ?? '').replace(/_/g, ' ');
  try {
    await withFull([...new Set(list.flatMap(shotsOf))], (t) => ($('#msg', ov).textContent = t), async () => {
      for (const it of list) {
        const al = it.kind === 'pair' ? it.afterLabel : it.kind === 'stack' ? it.rows[0].afterLabel : '';
        const img = F.renderStock(it, fin, base(), 1080);
        const e: F.StockEntry = { id: F.newId(), img, caption: [names, al && wordFor(al)].filter(Boolean).join('　') };
        stock.push(e);
        if (stockSel.length < 4) stockSel.push(e.id);
        await tick();
      }
    });
    toast(`ストックに ${list.length} 件入れました（ストック ${stock.length} 件）`);
  } catch (e) {
    console.error(e);
    alert('ストックに入れられませんでした。');
  } finally {
    ov.remove();
  }
}

function toFile(c: HTMLCanvasElement, name: string, type: string): Promise<File> {
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(new File([b], name, { type })) : rej(new Error('toBlob'))), type, type === 'image/jpeg' ? 0.92 : undefined),
  );
}

function showExport(files: { file: File; prev: HTMLCanvasElement }[], to: SaveTo) {
  setScreen('export');
  app.replaceChildren(h(topBar(backBtn('仕上げに戻る'), '書き出し')), h(prog(5)));
  app.append(
    h(`<section class="card exsum"><span>${icon('layers', 16)}${esc(finFrom?.name ?? 'カスタム')}</span><span class="note mono">${files.length}枚 · ${fin.size.w}×${fin.size.h} · ${
      F.hasAlpha(fin) ? 'PNG' : 'JPEG'
    }</span></section>`),
  );
  const list = h(`<div class="list files"></div>`);
  files.forEach((f) => {
    const row = h(`<div class="file"><span class="fthumb"></span><span class="file-t"><b class="mono">${esc(f.file.name)}</b><small>${Math.round(f.file.size / 1024)} KB</small></span></div>`);
    $('.fthumb', row).append(f.prev);
    list.append(row);
  });
  app.append(list);
  const plain = files.map((f) => f.file);
  const canShare = !!navigator.canShare?.({ files: plain });
  const foot = h(`<div class="foot">
    <button class="btn" id="share">${icon('share', 18)}${canShare ? `${files.length}枚を写真に保存` : `${files.length}枚をダウンロード`}</button>
    <div class="cont">
      ${typeof to === 'string' ? (to ? `<p class="note">${esc(to)}</p>` : '') : `<p class="note" style="word-break:break-all">Dropbox にも保存しますか？　保存先：${esc(dbx.createdFolder(to.p, to).replace(/^\//, '').replace(/\//g, ' / '))}</p><button class="btn ghost" id="dbxsave">${icon('folder', 18)}<span>Dropbox にも保存する</span></button><div class="cont" id="dbxst" role="status"></div>`}
      <button class="btn ghost" id="again">${icon('refresh', 18)}${patient ? '同じ患者で別のものを作る' : '別のものを作る'}</button>
      ${kind === 'pair' || kind === 'stack' ? `<button class="btn ghost" id="stock">${icon('plus', 18)}複数症例のストックに入れる<small class="note">（${stock.length}件）</small></button>` : ''}
      <div class="two"><button class="btn ghost" id="prompt">${icon('copy', 18)}依頼文</button><button class="btn ghost" id="top">TOP へ</button></div></div></div>`);
  app.append(foot);
  $('#back').onclick = showFinish;
  $('#share').onclick = async () => {
    if (canShare) {
      try {
        await navigator.share({ files: plain });
      } catch {
        return; /* キャンセル */
      }
    } else {
      for (const f of plain) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(f);
        a.download = f.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      }
    }
    toast('保存しました');
    // 保存が済んだら、次の行き先を目立たせる
    $('#share').classList.add('ghost');
    $('#again').classList.remove('ghost');
  };
  if (typeof to !== 'string') bindCreated(plain, to, $<HTMLButtonElement>('#dbxsave'), $('#dbxst'));
  $('#again').onclick = showMake;
  const st = document.querySelector<HTMLButtonElement>('#stock');
  if (st)
    st.onclick = async () => {
      st.disabled = true;
      await addToStock();
      st.innerHTML = `${icon('check', 18)}ストックに入れました<small class="note">（${stock.length}件）</small>`;
    };
  $('#prompt').onclick = showPrompt;
  $('#top').onclick = () => showTop();
}

/** 「Dropbox にも保存する」ボタンの動き。進み具合・保存先・できなかった理由を st に出す */
function bindCreated(files: File[], to: Exclude<SaveTo, string>, b: HTMLButtonElement, st: HTMLElement) {
  const text = (t: string) => ($('span', b).textContent = t);
  const date = new Date();
  let done = 0; // 途中で失敗したら、もう一度押したときに残りだけを送る
  b.onclick = async () => {
    if (done >= files.length) return;
    const start = done;
    const busy = () => st.replaceChildren(h(`<p class="note center">保存中… ${done} / ${files.length}枚</p>`));
    busy();
    b.classList.remove('m-invalid');
    try {
      const { folder } = await sendButton(b, () => dbx.uploadCreated(to.p, { ...to, date }, files.slice(start), (n) => ((done = start + n), busy())));
      st.replaceChildren(h(`<p class="note">${files.length}枚を保存しました。場所：${esc(folder.replace(/^\//, '').replace(/\//g, ' / '))}</p>`));
      notice(`Dropbox の作成画像に ${files.length} 枚保存しました`);
      // sendButton は少しすると元のボタンに戻すので、その後で「保存済み」にする（同じ画像を二重に保存しないように）
      setTimeout(() => {
        text('Dropbox に保存済み');
        b.disabled = true;
      }, 1700);
    } catch (e) {
      console.error(e);
      text(done ? `残りの${files.length - done}枚をもう一度保存` : 'もう一度 Dropbox に保存');
      const why = `${done ? `${files.length}枚のうち${done}枚だけ保存できました。` : 'Dropbox に保存できませんでした。'}${String((e as Error).message ?? e)}`;
      st.replaceChildren(h(alertBox(why)));
      notice(why, { error: true, ms: 5000 });
      if (e instanceof dbx.NeedRelogin || !dbx.isLoggedIn()) {
        const re = h(`<div class="cont"><button class="btn ghost">Dropbox にログインし直す</button>
          <p class="note">Dropbox の画面に移ります。作った画像は残らないので、先にダウンロードしておくと安心です。戻ったら、TOP の最近の患者を開いて「続きから」を押すと、仕上げの画面から書き出し直せます。</p></div>`);
        const rb = $<HTMLButtonElement>('button', re);
        rb.onclick = () => {
          rb.disabled = true;
          saveNow();
          dbx.loginAgain().catch((err) => {
            rb.disabled = false;
            alert(String(err.message ?? err));
          });
        };
        st.append(re);
      }
    }
  };
}

// =====================================================================
// 複数症例（ストックから選んで並べる）
// =====================================================================
function showStock() {
  const restore = setScreen('stock');
  purpose = 'multi';
  kind = 'multi';
  stockSel = stockSel.filter((id) => stock.some((e) => e.id === id));
  app.replaceChildren(h(topBar(backBtn('目的に戻る'), `複数症例<small>${stockSel.length} / ${stock.length}件</small>`)), h(prog(2)));
  app.append(
    h(`<p class="note">${icon('lock', 14)}ストックはアプリを開いている間だけ残ります（写真は端末に保存しません）。比較ペア・2段組みの書き出し画面の「ストックに入れる」で増やせます。</p>`),
  );
  if (!stock.length) app.append(h(`<p class="note center">ストックはまだありません。</p>`));
  const list = h(`<div class="list stock"></div>`);
  stock.forEach((e, i) => {
    const n = stockSel.indexOf(e.id);
    const row = h(`<div class="stockrow ${n >= 0 ? 'on' : ''}">
      <button class="ck" aria-pressed="${n >= 0}" aria-label="並べる">${n >= 0 ? `<b>${n + 1}</b>` : icon('plus', 16)}</button>
      <span class="sthumb"></span>
      <input class="scap" value="${esc(e.caption)}" placeholder="説明（術式・経過など）" aria-label="説明">
      <span class="sacts"><button class="ib sm" data-up ${i ? '' : 'disabled'} aria-label="上へ">${icon('up', 16)}</button>
      <button class="ib sm" data-del aria-label="ストックから消す">${icon('trash', 16)}</button></span></div>`);
    const k = 72 / Math.max(e.img.width, e.img.height);
    const c = document.createElement('canvas');
    c.width = Math.round(e.img.width * k);
    c.height = Math.round(e.img.height * k);
    c.getContext('2d')!.drawImage(e.img, 0, 0, c.width, c.height);
    $('.sthumb', row).append(c);
    $('.ck', row).onclick = () => {
      if (n >= 0) stockSel.splice(n, 1);
      else if (stockSel.length < 4) stockSel.push(e.id);
      else return toast('1枚に並べられるのは4件までです');
      showStock();
    };
    const cap = $<HTMLInputElement>('.scap', row);
    cap.onchange = () => (e.caption = cap.value);
    $('[data-up]', row).onclick = () => (([stock[i - 1], stock[i]] = [stock[i], stock[i - 1]]), showStock());
    $('[data-del]', row).onclick = () => {
      stock.splice(i, 1);
      stockSel = stockSel.filter((x) => x !== e.id);
      showStock();
    };
    list.append(row);
  });
  app.append(list);
  app.append(
    h(`<section class="card"><div class="fld"><span>並べ方</span><div class="chips">${[1, 2]
      .map((c) => `<button class="chip ${multiCols === c ? 'on' : ''}" data-cols="${c}">${c === 1 ? '縦に1列' : '2列'}</button>`)
      .join('')}</div><small class="note">選んだ順（番号）に、左上から並べます。</small></div></section>`),
  );
  $$<HTMLButtonElement>('[data-cols]').forEach((b) => (b.onclick = () => ((multiCols = Number(b.dataset.cols)), showStock())));
  const ok = stockSel.length >= 2;
  app.append(h(`<div class="foot"><button class="btn" id="next" ${ok ? '' : 'disabled'}>${ok ? `仕上げへ（${stockSel.length}件を1枚に）${icon('chev', 18)}` : '2件以上選んでください'}</button></div>`));
  $('#back').onclick = showMake;
  $('#next').onclick = showFinish;
  restore();
}

// =====================================================================
// 院・医師（端末ごとに保存）
// =====================================================================
function showProfiles(back: () => void = () => showTop()) {
  const restore = setScreen('profiles');
  const cl = PF.activeClinic();
  const dr = PF.activeDoctor();
  app.replaceChildren(h(topBar(backBtn(), '院・医師')));
  app.append(h(`<h2 class="sect">院</h2>`));
  app.append(
    h(`<div class="chips wrap" id="clinics">${PF.clinics.map((c) => `<button class="chip ${c.id === cl.id ? 'on' : ''}" data-c="${c.id}">${esc(c.name)}</button>`).join('')}
      <button class="chip" id="cadd">${icon('plus', 14)}院を追加</button></div>`),
  );
  const words: [string, string][] = [['', 'テンプレートのまま'], ...F.allLabelWords().map((w) => [w.id, w.label] as [string, string])];
  const shapes: [string, string][] = [['', 'テンプレートのまま'], ['text', '文字だけ'], ['pill', '文字の背景（角丸）']];
  const lplaces: [string, string][] = [['', 'テンプレートのまま'], ['tr', '右上'], ['tl', '左上'], ['br', '右下'], ['bl', '左下'], ['bc', '下中央'], ['seam', 'ペアの境目']];
  const opt = (list: [string, string][], cur: string) => list.map(([v, t]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const form = h(`<section class="card form prof">
    <div class="two"><label class="fld"><span>院の名前</span><input data-f="name" value="${esc(cl.name)}"></label>
      <label class="fld"><span>Instagram</span><input data-f="handle" value="${esc(cl.handle)}" placeholder="zetith_xxx" autocomplete="off"></label></div>
    <div class="two"><label class="fld"><span>フォルダ名の院の欄</span><input data-f="match" value="${esc(cl.match)}" placeholder="銀・池・新・心・福"><small class="note">患者を開くと、この院に切り替わります</small></label>
      <label class="fld"><span>症例写真フォルダ</span><input data-f="root" value="${esc(cl.root)}" placeholder="空なら自動で探す"><small class="note">Dropbox の場所（例: 症例写真）</small></label></div>
    <div class="two"><label class="fld"><span>時期ラベルの言葉</span><select data-f="labelWord">${opt(words, cl.labelWord)}</select></label>
      <label class="fld"><span>時期ラベルの形</span><select data-f="labelShape">${opt(shapes, cl.labelShape)}</select></label></div>
    <label class="fld"><span>ロゴの位置</span><select data-f="logoPlace">${opt(lplaces, cl.logoPlace)}</select></label>
    <label class="fld"><span>投稿の最後に付ける文の型</span><textarea data-f="format" rows="9">${esc(cl.format)}</textarea>
      <small class="note">${PF.PLACEHOLDERS.map(([k, t]) => `<code>${k}</code> ${t}`).join('　')}。中身が空の行と見出しは自動で消えます。</small></label>
    <label class="fld"><span>院の住所（{address}）</span><textarea data-f="address" rows="2" placeholder="〒…　住所・最寄り駅">${esc(cl.address)}</textarea>
      <button class="chip sm" id="caddr" type="button">${icon('copy', 12)}住所をコピー</button></label>
    <label class="fld"><span>住所・案内（{footer}）</span><textarea data-f="footer" rows="3" placeholder="住所・最寄り駅・予約の方法など">${esc(cl.footer)}</textarea></label>
    <label class="fld"><span>ハッシュタグ（{hashtags}）</span><textarea data-f="hashtags" rows="2" placeholder="#鼻整形 #二重整形">${esc(cl.hashtags)}</textarea></label>
    <div class="two"><button class="btn ghost" id="cfmt">型を初期に戻す</button><button class="btn ghost" id="cdel" ${PF.clinics.length > 1 ? '' : 'disabled'}>${icon('trash', 16)}この院を消す</button></div>
  </section>`);
  app.append(form);
  $$<HTMLInputElement>('[data-f]', form).forEach((el) => {
    el.onchange = () => {
      (cl as unknown as Record<string, string>)[el.dataset.f!] = el.value;
      PF.saveClinics();
      if (el.dataset.f === 'root') dbx.setRootOverride(cl.root);
      if (el.dataset.f === 'name') showProfiles(back);
    };
  });
  $('#caddr', form).onclick = () => navigator.clipboard?.writeText(cl.address).then(() => toast('住所をコピーしました'));
  $('#cfmt', form).onclick = () => ((cl.format = PF.DEFAULT_FORMAT), PF.saveClinics(), showProfiles(back));
  $('#cdel', form).onclick = () => {
    if (!confirm(`「${cl.name}」の設定を消しますか？`)) return;
    PF.clinics.splice(PF.clinics.indexOf(cl), 1);
    PF.saveClinics();
    PF.setActive(PF.clinics[0].id);
    showProfiles(back);
  };
  $$<HTMLButtonElement>('[data-c]').forEach((b) => (b.onclick = () => (PF.setActive(b.dataset.c!), dbx.setRootOverride(PF.activeClinic().root), showProfiles(back))));
  $('#cadd').onclick = () => {
    const c: PF.Clinic = { ...cl, id: PF.newId(), name: '新しい院', handle: '', match: '', root: '' };
    PF.clinics.push(c);
    PF.saveClinics();
    PF.setActive(c.id);
    showProfiles(back);
  };

  app.append(h(`<h2 class="sect">時期ラベルの言葉（自分で追加）</h2>`));
  const cwBox = h(`<section class="card form prof"><p class="note">「術前 / 術後6ヶ月」のような言葉の組を足すと、上の「時期ラベルの言葉」と仕上げ画面で選べます。期間は <code>{p}</code> に入ります（6ヶ月・3週間など）。</p></section>`);
  F.customWords.forEach((w, i) => {
    const r = h(`<div class="cwrow"><div class="two"><input data-w="name" value="${esc(w.name)}" placeholder="呼び名" aria-label="呼び名"><input data-w="before" value="${esc(w.before)}" placeholder="術前" aria-label="術前の言葉"></div>
      <div class="two"><input data-w="afterP" value="${esc(w.afterP)}" placeholder="術後{p}" aria-label="術後（期間あり）"><input data-w="after" value="${esc(w.after)}" placeholder="術後" aria-label="術後（期間なし）"></div>
      <button class="ib sm" data-wdel aria-label="この言葉を消す">${icon('trash', 16)}</button></div>`);
    $$<HTMLInputElement>('[data-w]', r).forEach((el) => (el.onchange = () => ((w as unknown as Record<string, string>)[el.dataset.w!] = el.value, F.saveCustomWords())));
    $('[data-wdel]', r).onclick = () => {
      F.customWords.splice(i, 1);
      PF.clinics.forEach((c) => c.labelWord === w.id && (c.labelWord = ''));
      F.saveCustomWords();
      PF.saveClinics();
      showProfiles(back);
    };
    cwBox.append(r);
  });
  cwBox.append(h(`<button class="btn ghost" id="cwadd">${icon('plus', 18)}言葉を追加</button>`));
  $('#cwadd', cwBox).onclick = () => {
    F.customWords.push({ id: 'w' + PF.newId(), name: '', before: '術前', after: '術後', afterP: '術後{p}' });
    F.saveCustomWords();
    showProfiles(back);
  };
  app.append(cwBox);

  app.append(h(`<h2 class="sect">医師</h2>`));
  const dl = h(`<div class="list docs"></div>`);
  const none = h(`<button class="docrow ${dr ? '' : 'on'}"><span class="dph"></span><span class="doc-t"><b>選ばない</b><small>医師の宣材・名前を載せない</small></span></button>`);
  none.onclick = () => (PF.setActive(null, null), showProfiles(back));
  dl.append(none);
  PF.doctors.forEach((d, i) => {
    const on = dr?.id === d.id;
    const row = h(`<div class="docrow ${on ? 'on' : ''}">
      <button class="dph" aria-label="宣材写真を選ぶ">${d.photo ? `<img src="${d.photo}" alt="">` : icon('photos', 22)}</button>
      <div class="doc-t">
        <div class="two"><input data-d="name" value="${esc(d.name)}" placeholder="名前" aria-label="名前"><input data-d="title" value="${esc(d.title)}" placeholder="肩書き（院長など）" aria-label="肩書き"></div>
        <div class="two"><input data-d="handle" value="${esc(d.handle)}" placeholder="Instagram" aria-label="Instagram"><select data-d="clinicId" aria-label="院">${PF.clinics
          .map((c) => `<option value="${c.id}" ${c.id === d.clinicId ? 'selected' : ''}>${esc(c.name)}</option>`)
          .join('')}</select></div>
      </div>
      <div class="doc-a"><button class="chip ${on ? 'on' : ''}" data-use>${on ? '選択中' : '選ぶ'}</button>
        ${d.photo ? `<button class="ib sm" data-nophoto aria-label="宣材写真を外す">${icon('close', 16)}</button>` : ''}
        <button class="ib sm" data-del aria-label="この医師を消す">${icon('trash', 16)}</button></div></div>`);
    $$<HTMLInputElement>('[data-d]', row).forEach((el) => {
      el.onchange = () => {
        (d as unknown as Record<string, string>)[el.dataset.d!] = el.value;
        PF.saveDoctors();
      };
    });
    $('[data-use]', row).onclick = () => (PF.setActive(d.clinicId || null, d.id), dbx.setRootOverride(PF.activeClinic().root), showProfiles(back));
    $('.dph', row).onclick = () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/*';
      inp.onchange = async () => {
        const f = inp.files?.[0];
        if (!f) return;
        const keep = d.photo;
        d.photo = await PF.photoToData(f);
        if (!PF.saveDoctors()) {
          d.photo = keep;
          alert('この端末に保存できませんでした（保存できる量の上限）。ほかの医師の写真を外してから試してください。');
        }
        showProfiles(back);
      };
      inp.click();
    };
    const np = row.querySelector<HTMLButtonElement>('[data-nophoto]');
    if (np) np.onclick = () => ((d.photo = ''), PF.saveDoctors(), showProfiles(back));
    $('[data-del]', row).onclick = () => {
      if (!confirm(`「${d.name || '名前なし'}」を消しますか？`)) return;
      PF.doctors.splice(i, 1);
      PF.saveDoctors();
      if (on) PF.setActive(null, null);
      showProfiles(back);
    };
    dl.append(row);
  });
  app.append(dl);
  app.append(h(`<button class="btn ghost" id="dadd">${icon('plus', 18)}医師を追加</button>`));
  $('#dadd').onclick = () => {
    const d: PF.Doctor = { id: PF.newId(), name: '', title: '', clinicId: cl.id, handle: '', photo: '' };
    PF.doctors.push(d);
    PF.saveDoctors();
    PF.setActive(null, d.id);
    showProfiles(back);
  };
  app.append(h(`<p class="note center">${icon('lock', 14)}院・医師の設定と宣材写真は、この端末にだけ保存されます。</p>`));
  $('#back').onclick = back;
  restore();
}

// =====================================================================
// 書き出しテンプレートの管理
// =====================================================================
function showTemplates(back: () => void = () => showTop()) {
  const restore = setScreen('templates');
  app.replaceChildren(
    h(topBar(backBtn(), '書き出しテンプレート', `<button class="ib" id="add" aria-label="テンプレートを追加">${icon('plus')}</button>`)),
  );
  const list = h(`<div class="list tpls"></div>`);
  templates.forEach((t, i) => {
    const row = h(`<div class="tplm"><span class="tplthumb"></span>
      <div class="tplm-t"><input class="tn" value="${esc(t.name)}" aria-label="名前"><small>${esc(F.summary(t.settings))}</small>
        <div class="chips wrap">${(Object.keys(F.MAKE_LABEL) as F.MakeKind[])
          .map((k) => `<button class="chip tgl sm" data-def="${k}" aria-pressed="${t.defaultFor.includes(k)}">${icon('star', 12)}${F.MAKE_LABEL[k]}</button>`)
          .join('')}</div></div>
      <div class="tplm-a"><button class="ib sm" data-up ${i ? '' : 'disabled'} aria-label="上へ">${icon('up', 16)}</button>
        <button class="ib sm" data-dn ${i < templates.length - 1 ? '' : 'disabled'} aria-label="下へ">${icon('down', 16)}</button>
        <button class="ib sm" data-dup aria-label="複製">${icon('copy', 16)}</button>
        <button class="ib sm" data-del aria-label="削除" ${templates.length > 1 ? '' : 'disabled'}>${icon('trash', 16)}</button></div></div>`);
    $('.tplthumb', row).append(schematic(t.settings, 56));
    const tn = $<HTMLInputElement>('.tn', row);
    tn.onchange = () => ((t.name = tn.value.trim() || t.name), F.saveTemplates(templates));
    $$<HTMLButtonElement>('[data-def]', row).forEach((b) => {
      b.onclick = () => {
        const k = b.dataset.def as F.MakeKind;
        // 星は作るものごとに1つだけ
        for (const x of templates) x.defaultFor = x.defaultFor.filter((v) => v !== k);
        if (b.getAttribute('aria-pressed') !== 'true') t.defaultFor.push(k);
        F.saveTemplates(templates);
        showTemplates(back);
      };
    });
    const mv = (d: number) => {
      [templates[i], templates[i + d]] = [templates[i + d], templates[i]];
      F.saveTemplates(templates);
      showTemplates(back);
    };
    $('[data-up]', row).onclick = () => mv(-1);
    $('[data-dn]', row).onclick = () => mv(1);
    $('[data-dup]', row).onclick = () => {
      templates.splice(i + 1, 0, { id: F.newId(), name: `${t.name}（コピー）`, settings: F.cloneFinish(t.settings), defaultFor: [] });
      F.saveTemplates(templates);
      showTemplates(back);
    };
    $('[data-del]', row).onclick = () => {
      const [gone] = templates.splice(i, 1);
      F.saveTemplates(templates);
      if (finFrom?.id === gone.id) finFrom = null;
      showTemplates(back);
      toast(`「${gone.name}」を削除しました`, () => {
        templates.splice(i, 0, gone);
        F.saveTemplates(templates);
        showTemplates(back);
      });
    };
    list.append(row);
  });
  app.append(list, h(`<p class="note center">${icon('lock', 14)}テンプレートはこの端末に保存されます。星は「その作るもので最初に使う」印です。</p>`));
  $('#back').onclick = back;
  $('#add').onclick = () => {
    templates.push({ id: F.newId(), name: '新しいテンプレート', settings: F.cloneFinish(F.DEFAULT_FINISH), defaultFor: [] });
    F.saveTemplates(templates);
    showTemplates(back);
  };
  restore();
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
/** いまの患者（なければ依頼文の術式）に当たる術式マスタの行 */
function procRows() {
  return MS.matchedRows(MS.matchProcedures(patient?.procedures || prompt.procedures));
}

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

// =====================================================================
// ChatGPT 依頼文
// =====================================================================
/** 投稿の最後に付ける文（いまの院の型・医師・経過で） */
const caption = (rows: MS.MasterRow[]) => (rows.length ? PF.captionText(PF.activeClinic(), rows, { doctor: PF.activeDoctor(), progress: prompt.progress }) : '');
function showPrompt() {
  const from = screen;
  setScreen('prompt');
  const chip = (on: boolean, attr: string, label: string) => `<button class="chip ${on ? 'on' : ''}" ${attr}>${label}</button>`;
  app.replaceChildren(
    h(topBar(backBtn(), '依頼文')),
    ...(patient ? [h(`<p class="chip from">${esc(patient.kana || patient.karte)}さんの情報から入力しています</p>`)] : []),
    h(`<section class="card form">
      <label class="fld"><span>術式</span>
        <input id="procedures" value="${esc(prompt.procedures)}" placeholder="鼻フル(肋)_貴族猫" autocomplete="off">
        <small class="note">フォルダ名の術式部分をそのまま貼れます</small></label>
      <div class="pmatch" id="pmatch"></div>
      <div class="fld"><span>経過</span><div class="chips wrap" id="pg">${PROGRESS_OPTIONS.map((o) => chip(o.value === progress, `data-v="${o.value}"`, o.label)).join('')}</div></div>
      <div class="fld"><span>性別・範囲</span><div class="chips wrap">
        <span class="chips" id="sex">${chip(prompt.sex === '女性', '', '女性')}${chip(prompt.sex === '男性', '', '男性')}</span>
        <span class="chips" id="scope">${chip(prompt.scope === '部分モニター', '', '部分')}${chip(prompt.scope === '全顔モニター', '', '全顔')}</span>
      </div></div>
      <div class="fld"><span>そのほか</span><div class="chips wrap">
        <button class="chip tgl" id="rev" aria-pressed="${prompt.revision}">他院修正</button>
        <button class="chip tgl" id="en" aria-pressed="${prompt.english}">英訳を付ける</button></div></div>
      <label class="fld"><span>悩み</span><textarea id="concern" rows="2" placeholder="鼻先が丸い、中顔面が平坦">${esc(prompt.concern)}</textarea></label>
      <label class="fld"><span>ひとこと</span><textarea id="comment" rows="3" placeholder="こだわり・施術のポイント">${esc(prompt.comment)}</textarea></label>
    </section>`),
    h(`<p class="note">${icon('lock', 14)}患者様の氏名・カルテ番号は依頼文に入れません。</p>`),
    h(`<pre class="promptbox" id="out" aria-label="依頼文のプレビュー"></pre>`),
    h(`<div class="foot row2">
      <button class="btn" id="copy">${icon('copy', 18)}<span>コピーする</span></button>
      <a class="btn ghost" href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPT ${icon('ext', 16)}</a></div>`),
    h(`<h2 class="sect">投稿の最後に付ける文</h2>`),
    h(`<div class="chips wrap" id="pcl">${PF.clinics
      .map((c) => `<button class="chip ${c.id === PF.activeClinic().id ? 'on' : ''}" data-c="${c.id}">${esc(c.name)}</button>`)
      .join('')}<button class="chip" id="pfedit">${icon('sliders', 14)}院の型を直す</button></div>`),
    h(`<p class="note">施術内容・費用・モニター価格・リスク・ダウンタイムを、術式マスタから院の型で作ります。キャプションの最後に貼ってください。</p>`),
    h(`<div id="discwarn"></div>`),
    h(`<pre class="promptbox" id="disc" aria-label="投稿の最後に付ける文"></pre>`),
    h(`<div class="foot"><button class="btn" id="copy2">${icon('copy', 18)}<span>コピーする</span></button></div>`),
  );
  const out = $('#out');
  const official = () => MS.matchedRows(MS.matchProcedures(prompt.procedures)).map((r) => r.name).join('、');
  const update = () => {
    out.textContent = buildPrompt(prompt, official());
    const ms = MS.matchProcedures(prompt.procedures);
    const rows = MS.matchedRows(ms);
    $('#pmatch').innerHTML = !MS.master()
      ? `<small class="note">術式マスタがまだ読み込まれていません（ツールの「術式マスタ」から）</small>`
      : ms
          .map((m) =>
            m.row
              ? `<span class="pm"><b>${esc(m.token)}</b>→${esc(m.row.name)}</span>`
              : `<span class="pm none"><b>${esc(m.token)}</b>→ マスタにありません</span>`,
          )
          .join('');
    const disc = caption(rows);
    $('#disc').textContent = disc || '（術式マスタに当たる術式がありません）';
    $<HTMLButtonElement>('#copy2').disabled = !disc;
    const missing = ms.filter((m) => !m.row);
    $('#discwarn').innerHTML =
      missing.length
        ? alertBox(
            [
              missing.length ? `「${missing.map((m) => m.token).join('」「')}」は術式マスタにないので、この文に入っていません。` : '',
            ]
              .filter(Boolean)
              .join(' '),
          )
        : '';
  };
  update();
  void MS.loadMaster().then(() => screen === 'prompt' && update());
  const bindText = (id: string, key: 'procedures' | 'concern' | 'comment') => {
    ($(`#${id}`) as HTMLInputElement).oninput = (e) => {
      prompt[key] = (e.target as HTMLInputElement).value;
      update();
    };
  };
  bindText('procedures', 'procedures');
  bindText('concern', 'concern');
  bindText('comment', 'comment');
  const group = (id: string, set: (b: HTMLButtonElement) => void) =>
    $$<HTMLButtonElement>(`#${id} .chip`).forEach((b) => {
      b.onclick = () => {
        $$(`#${id} .chip`).forEach((x) => x.classList.toggle('on', x === b));
        set(b);
        update();
      };
    });
  group('pg', (b) => {
    progress = b.dataset.v as Progress;
    prompt.progress = progressText(progress);
  });
  group('sex', (b) => (prompt.sex = b.textContent as PromptInput['sex']));
  group('scope', (b) => (prompt.scope = b.textContent === '全顔' ? '全顔モニター' : '部分モニター'));
  const toggle = (id: string, key: 'revision' | 'english') => {
    const b = $(`#${id}`);
    b.onclick = () => {
      prompt[key] = !prompt[key];
      b.setAttribute('aria-pressed', String(prompt[key]));
      update();
    };
  };
  toggle('rev', 'revision');
  toggle('en', 'english');
  const copyBtn = (id: string, text: () => string) =>
    ($(id).onclick = async () => {
      const b = $(id);
      try {
        await navigator.clipboard.writeText(text());
        b.classList.add('done');
        $('span', b).textContent = 'コピーしました';
        setTimeout(() => {
          b.classList.remove('done');
          $('span', b).textContent = 'コピーする';
        }, 1600);
      } catch {
        alert('コピーできませんでした。上の文章を長押ししてコピーしてください。');
      }
    });
  copyBtn('#copy2', () => caption(MS.matchedRows(MS.matchProcedures(prompt.procedures))));
  $$<HTMLButtonElement>('#pcl [data-c]').forEach(
    (b) =>
      (b.onclick = () => {
        PF.setActive(b.dataset.c!);
        $$('#pcl [data-c]').forEach((x) => x.classList.toggle('on', x === b));
        update();
      }),
  );
  $('#pfedit').onclick = () => showProfiles(showPrompt);
  $('#copy').onclick = async () => {
    const b = $('#copy');
    try {
      await navigator.clipboard.writeText(buildPrompt(prompt, official()));
      b.classList.add('done');
      $('span', b).textContent = 'コピーしました';
      setTimeout(() => {
        b.classList.remove('done');
        $('span', b).textContent = 'コピーする';
      }, 1600);
    } catch {
      alert('コピーできませんでした。上の文章を長押ししてコピーしてください。');
    }
  };
  $('#back').onclick = () => (from === 'export' ? showMake() : from === 'make' ? showMake() : showTop());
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
    async rounds(list: { name: string; files: File[] }[]) {
      patient = null;
      roundSessions = [];
      made = [];
      makeSel = null;
      rounds = list.map((r) => {
        const isB = /^before$/i.test(r.name);
        return { name: r.name, label: roundLabel(r.name, isB), isBefore: isB, shots: [] };
      });
      for (const [i, r] of list.entries()) await analyzeInto(rounds[i], r.files, [], () => {});
      showMake();
    },
    state: () => ({ rounds, pairs, singles, sheet, fin, templates }),
    /** ② を、描いた顔（faces）か渡した写真で開く */
    async assistant(list?: { name: string; files: File[] }[]) {
      const { fakeRound } = await import('./assistant/sample-face');
      patient = null;
      roundSessions = [];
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
    screens: { local: () => showLocal(), profiles: () => showProfiles(), templates: () => showTemplates() },
  };
}



