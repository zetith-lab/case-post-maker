/**
 * ② アシスタントと TOP の画面案（docs/spec/アシスタントモードの画面案.md の絵）。開発サーバーで /lab/assistant.html を開く。
 * 本番のビルドには入らない。型・写真の自動入れ・描画は本物（src/doc）、写真は canvas で描いた仮の顔、患者・価格は架空。
 * 手元に testdata があれば、npx vite --config lab/vite.config.ts で開いて ?real=fk（または ik）を付けると実写真になる。
 */
import '../src/style.css';
import '../src/ui/motion.css';
import './assistant.css';
import { ANGLE_LABEL, ANGLES, type Angle, type Shot } from '../src/classify';
import { docFromType, swapShot } from '../src/doc/autofill';
import { builtinType, SLOT_LAYOUT_LABEL, slotsFor, type SlotLayout } from '../src/doc/catalog';
import { addLayers, findLayer, newDoc, newLayer, newPage, updateLayers, updatePage } from '../src/doc/model';
import { renderPage } from '../src/doc/render';
import type { CaseType, CaseTypeFile, Doc, Page, PhotoLayer, RenderCtx } from '../src/doc/types';
import { createType, emptyTypeFile, listTypes } from '../src/doc/typestore';
import { openEditor } from '../src/editor';
import { wordOf } from '../src/finish';
import { icon } from '../src/icons';
import { clinics } from '../src/profile';
import { newSide, PART_LABEL } from '../src/render';
import { bindSwitch, pop, sendButton, switchHtml, toast } from '../src/ui/motion';
import { fakeRound } from '../src/assistant/sample-face';
import { analyze } from '../src/detect';
import { REAL_SETS, realRounds } from './real-photos';

/* ---------- 仮のデータ（すべて架空） ---------- */
const root = document.getElementById('a')!;
const realSet = new URLSearchParams(location.search).get('real') ?? '';
const indexOnly = !location.hash.slice(1);
const real =
  realSet && !indexOnly
    ? await realRounds(realSet, (n, all) => (root.innerHTML = `<p class="load">写真を読み込んで、向きを判定中… ${n} / ${all} 枚</p>`)).catch((e) => (console.error(e), null))
    : null;
const before = real?.before ?? fakeRound('b', { skin: [178, 134, 112], nose: 0.2, seed: 11 });
const after = real?.after ?? fakeRound('a', { skin: [222, 178, 154], nose: 0, seed: 29, without: ['aori'] });
const when = real ? REAL_SETS[realSet].when : '1M';
const AFTER = `AFTER ${when}`;
const count = { before: real ? before.length : 24, after: real ? after.length : 22 };
const shots = { before, after };
const byId = new Map<string, Shot>([...before, ...after].map((s) => [s.id, s]));
const ctx: RenderCtx = {
  photo: (id) => {
    const s = byId.get(id);
    return s && { photo: s.photo, analysis: s.a, angle: s.angle };
  },
  image: () => undefined,
  logo: () => undefined,
};
const P = { kana: 'ミホン ハナコ', karte: '00000', doctor: '見本医師', proc: '鼻尖形成_小鼻縮小' };
const RECENT = [
  { ...P, clinic: '池袋', at: '今日', last: 'キャンペーンの小窓', cont: false },
  { kana: 'サンプル アイ', karte: '00001', doctor: '見本医師', proc: '切開リフト', clinic: '池袋', at: '昨日', last: '写真の確認まで', cont: true },
  { kana: 'テスト ユウコ', karte: '00002', doctor: '見本医師', proc: '二重全切開_目頭切開', clinic: '池袋', at: '12/12', last: '顔の比較ペア', cont: false },
  { kana: 'カリノ メイ', karte: '00003', doctor: '見本医師', proc: '鼻フル', clinic: '新宿', at: '12/10', last: '部位アップ・別々', cont: false },
];

let mode: 'moriya' | 'assistant' | 'manual' = 'assistant';
let clinicId = 'ikebukuro';
let types: CaseTypeFile = emptyTypeFile();
types = createType(types, { ...slotsFor('split', 810, 1080), name: '池袋 リールの小窓', w: 810, h: 1080, label: { style: 'box', pos: 'bl', size: 4.6, color: '#fff', bandColor: 'rgba(20,24,28,.72)' }, blurEyes: false, blackBg: 100, angles: ['obliqueL'], clinics: ['ikebukuro'] }).file;
const clinicName = () => clinics.find((c) => c.id === clinicId)?.name ?? '';
const make = (t: CaseType): Doc => docFromType(t, shots, { clinicId, afterLabel: AFTER });
let type = builtinType('campaign')!;
let doc = make(type);
const setType = (id: string) => {
  type = listTypes(types, clinicId, { includeHidden: true }).find((t) => t.id === id)!;
  doc = make(type);
  off.clear();
  for (const u of unitsOf(doc)) if (u.flatMap(photosOf).some((l) => !l.shotId)) off.add(u[0].id);
};
let sel: string | null = null;
const off = new Set<string>();

/* ---------- 部品 ---------- */
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
let queue: HTMLCanvasElement[] = [];
const put = (c: HTMLCanvasElement) => `<i data-cv="${queue.push(c) - 1}"></i>`;
const pic = (d: Doc, p: Page, h: number) => put(renderPage(p, ctx, { scale: Math.min(1, (h * 2) / p.h), pages: d.pages }));
const photosOf = (p: Page) => p.layers.filter((l): l is PhotoLayer => l.kind === 'photo');
/** 1 組＝前後 1 ペア。別々のファイルの型は 2 ページで 1 組 */
const unitsOf = (d: Doc): Page[][] => {
  const m = new Map<string, Page[]>();
  for (const p of d.pages) {
    const k = photosOf(p)[0]?.pairId ?? p.id;
    m.set(k, [...(m.get(k) ?? []), p]);
  }
  return [...m.values()];
};
const angleOf = (u: Page[]) => photosOf(u[0])[0].angleHint ?? 'front';
const lack = (d: Doc) =>
  unitsOf(d).flatMap((u) => u.flatMap(photosOf).filter((l) => !l.shotId).map((l) => `${ANGLE_LABEL[l.angleHint ?? 'front']}の${l.role === 'before' ? '術前' : '術後'}がありません`));
const ratio = (t: CaseType) => {
  const r = t.w / t.h;
  const near = ([[1, 1], [3, 4], [4, 3], [2, 1], [2, 3], [8, 7]] as const).find(([a, b]) => Math.abs(a / b - r) < 0.012);
  return near ? near.join(':') : `${r.toFixed(2)}:1`;
};
const spec = (t: CaseType) => `${t.arrangement === 'split' ? '前後を別々に' : '前後を 1 枚に'}・${ratio(t)}・<span class="num">${t.w}×${t.h}</span>`;
const names = (d: Doc) => {
  let n = 0;
  return unitsOf(d).filter((u) => !off.has(u[0].id)).flatMap((u) =>
    u.map((p) => ({ p, name: `${String(++n).padStart(2, '0')}_${ANGLE_LABEL[angleOf(u)].replace(/[（）]/g, '')}${u.length > 1 ? (photosOf(p)[0].role === 'before' ? '_BEFORE' : '_AFTER') : ''}.jpg` })),
  );
};
const STEPS = [['patient', '撮影回'], ['types', '型'], ['photos', '写真'], ['export', '書き出し']] as const;
const bar = (now: string, back: string, right = '') => {
  const at = STEPS.findIndex(([k]) => k === now);
  return `<header class="bar"><div class="bar-l"><button class="ic" data-go="${back}" aria-label="戻る">${icon('back')}</button>
    <span class="who"><b>${P.kana}</b> <small class="num">${P.karte}</small></span></div>
    <nav class="steps">${STEPS.map(([k, l], i) => `${i ? icon('chev', 14) : ''}${i < at ? `<button data-go="${k}">${l}</button>` : `<span class="${i === at ? 'now' : ''}">${l}</span>`}`).join('')}</nav>
    <div class="bar-r">${right}<button class="ic" aria-label="ご意見・改善の提案を送る">${icon('msg')}</button></div></header>`;
};

/* ---------- 型の絵：Canva の投稿のどこに入るか ＋ 出る写真 ---------- */
type Rect = [x: number, y: number, w: number, h: number];
/** 大きさは測った値（アシスタントモード.md）。置き場所は目安 */
interface Place { use: string; where: string; post: [number, number]; slots: Rect[] }
const FEED: [number, number] = [1080, 1350];
const STORY: [number, number] = [1080, 1920];
const PLACE: Record<string, Place> = {
  campaign: { use: 'キャンペーン投稿の、縦長の小さな窓 2 つ', where: 'フィード', post: FEED, slots: [[90, 560, 424, 565], [566, 560, 424, 565]] },
  'catalog-pair': { use: '鼻整形カタログの 1 枚目', where: 'フィード', post: FEED, slots: [[27, 540, 1027, 766]] },
  'catalog-rows': { use: '鼻整形カタログの 2 枚目。斜めと横の 2 段', where: 'フィード', post: FEED, slots: [[50, 330, 980, 450], [50, 820, 980, 450]] },
  'face-pair': { use: '横幅いっぱいの比較。向きごとに 1 ページ', where: 'フィード', post: FEED, slots: [[0, 169, 1080, 1012]] },
  'story-lr': { use: '真四角に近い写真を、左右に並べる', where: 'ストーリー', post: STORY, slots: [[0, 700, 540, 520], [540, 700, 540, 520]] },
  'story-tb': { use: '目元のアップを、上下に並べる', where: 'ストーリー', post: STORY, slots: [[0, 420, 1080, 534], [0, 990, 1080, 534]] },
  'part-pair': { use: '部位のアップを、横長の 1 枚で', where: 'フィード', post: FEED, slots: [[0, 405, 1080, 540]] },
  'part-split': { use: '部位のアップを、上下 2 段に 1 枚ずつ', where: 'フィード', post: FEED, slots: [[0, 130, 1080, 534], [0, 690, 1080, 534]] },
  'concern-card': { use: '鼻のお悩み別 4 マスの、1 マス分', where: 'フィード', post: FEED, slots: [[86, 330, 427, 375], [567, 330, 427, 375], [86, 830, 427, 375], [567, 830, 427, 375]] },
  'reel-pair': { use: 'リールの動画に重ねる小窓', where: 'リール', post: STORY, slots: [[263, 1240, 554, 388]] },
};
/** 自分で作った型：写真欄の大きさから、真ん中に置く */
function placeFor(use: string, where: string, w: number, h: number, split: boolean): Place {
  const post = where === 'フィード' ? FEED : STORY;
  const k = Math.min(1, post[0] / w, post[1] / h);
  const [sw, sh] = [w * k, h * k];
  const y = (post[1] - sh) / 2;
  const slots: Rect[] = !split
    ? [[(post[0] - sw) / 2, y, sw, sh]]
    : sw * 2 + 24 <= post[0]
      ? [[post[0] / 2 - sw - 12, y, sw, sh], [post[0] / 2 + 12, y, sw, sh]]
      : [[(post[0] - sw) / 2, post[1] / 2 - sh - 12, sw, sh], [(post[0] - sw) / 2, post[1] / 2 + 12, sw, sh]];
  return { use, where, post, slots };
}
const ownPlace = placeFor('リールの小窓に、前後を 1 枚ずつ', 'リール', 400, 533, true);
const placeOf = (t: CaseType) => PLACE[t.id] ?? ownPlace;
/** 型の絵のラベルは、小さくても位置が読めるように大きめに描く */
const makeBig = (t: CaseType) => make(t.label ? { ...t, label: { ...t.label, size: t.label.style === 'corner' ? 10 : 11 } } : t);
/** 左に Canva の投稿（写真が入る所）、右に出る写真（1 枚ずつ枠で囲む）。どの型も高さ h にそろえる */
function typePic(t: CaseType, h: number, room: number, pl: Place = placeOf(t), caption = false): string {
  const d = makeBig(t);
  const k = h / pl.post[1];
  const split = t.arrangement === 'split';
  const px = (n: number) => `${(n * k).toFixed(1)}px`;
  const mini = `<span class="post" style="width:${px(pl.post[0])};height:${h}px">${pl.slots
    .map(([x, y, w, hh], i) => `<span class="slot" style="left:${px(x)};top:${px(y)};width:${px(w)};height:${px(hh)}">${d.pages[i] && (split || t.angles.length > 1 || !i) && i < (t.id === 'concern-card' ? 1 : 9) ? pic(d, d.pages[i], hh * k) : ''}</span>`)
    .join('')}</span>`;
  // 出る写真：同じ組を重ねずに並べる。横長は上下、縦長は左右
  const show = d.pages.slice(0, split || t.id === 'catalog-rows' ? 2 : 1);
  const tall = t.w / t.h > 1.2 && show.length > 1;
  const n = show.length;
  const s = tall ? Math.min(room / t.w, (h - 8) / n / t.h) : Math.min((room - 8 * (n - 1)) / n / t.w, h / t.h);
  const files = `<span class="outs ${tall ? 'col' : ''}" style="width:${room}px;height:${h}px">${show
    .map((p) => `<span class="out ${d.pages.length > 2 && !split ? 'many' : ''}" style="width:${(t.w * s).toFixed(1)}px;height:${(t.h * s).toFixed(1)}px">${pic(d, p, t.h * s)}</span>`)
    .join('')}</span>`;
  return `<span class="tp">${caption ? `<span><small>Canva の${pl.where}</small>${mini}</span><span><small>出る写真 ${d.pages.length} 枚</small>${files}</span>` : mini + files}</span>`;
}
const LABEL_POS: Record<string, string> = { bl: '左下', tl: '左上', br: '右下', tr: '右上', bc: '下の帯', tc: '上の帯' };
const labelWord = (t: CaseType) => (!t.label ? 'ラベルなし' : t.label.style === 'band' ? 'ラベルは下の帯' : `ラベル${LABEL_POS[t.label.pos] ?? ''}${t.label.style === 'box' ? '・箱入り' : ''}`);
const shape = (t: CaseType) => {
  const r = t.w / t.h;
  return `${r > 1.6 ? '横長' : r > 1.12 ? 'やや横長' : r > 0.9 ? 'ほぼ正方形' : '縦長'} ${ratio(t)}`;
};
const how = (t: CaseType) => (t.arrangement === 'split' ? '前後を別々の写真で' : '前後を並べて 1 枚で');

/* ---------- TOP ---------- */
const ENT = {
  moriya: ['症例投稿', '守屋先生の投稿用。6 ペアと表紙を 1080×1012 で出す'],
  assistant: ['アシスタント', '院の Canva の写真欄に合う大きさで、写真だけ出す'],
  manual: ['手動', '文字・図形・ロゴ・ページまで、自分で組む'],
} as const;
function top(m: typeof mode = mode, first = false) {
  mode = m;
  const art = () => {
    if (m === 'assistant') {
      const a = make(builtinType('campaign')!);
      return a.pages.map((p) => pic(a, p, 168)).join('');
    }
    let d = make(builtinType('face-pair')!);
    if (m === 'manual') {
      const p = { ...d.pages[0], h: 1350 };
      d = updatePage(d, p.id, { h: p.h, bg: '#f3eee6' });
      const base = { color: '#4a3f35', align: 'center' as const, x: 60, w: 960 };
      d = addLayers(d, p.id, [
        newLayer('text', p, { ...base, text: '鼻尖形成と小鼻縮小', size: 84, weight: 700, y: 1060, h: 110 }),
        newLayer('text', p, { ...base, text: '術後 1 か月の経過', size: 48, weight: 400, y: 1195, h: 70 }),
      ]);
    }
    return d.pages.slice(0, m === 'moriya' ? 2 : 1).map((p) => pic(d, p, 168)).join('');
  };
  const ent = (k: typeof mode) => `<button class="ent ${k === m ? 'on' : ''}" data-mode="${k}" aria-pressed="${k === m}"><h2>${ENT[k][0]}</h2><small>${ENT[k][1]}</small>${k === m ? `<span class="ent-art">${art()}</span>` : ''}</button>`;
  const flow = { moriya: ['撮影回', '6 ペアと表紙を確認', '書き出し・依頼文'], assistant: ['撮影回', '型', '写真', '書き出し・術式名のコピー'], manual: ['撮影回', '大きさ・テンプレート', '文字や図形を置く', '書き出し'] }[m];
  // 入口ごとに違うのは、検索の上の 1 段と、最近の患者の右端（その入口で最後にしたこと）
  const head = () => {
    if (m === 'assistant')
      return `<div class="hd"><h3>${first ? '院を選ぶ' : '院'}</h3><small>${first ? '最初に 1 回だけ選びます。次からはこの院で開きます' : 'この端末で覚えています'}</small></div>
        <div class="segs">${clinics.map((c) => `<button data-clinic="${c.id}" class="${!first && c.id === clinicId ? 'on' : ''}">${c.name}</button>`).join('')}</div>`;
    if (m === 'moriya') {
      const d = make(builtinType('face-pair')!);
      const cover = d.pages[0];
      return `<div class="hd"><h3>途中の症例投稿</h3><small>${RECENT[1].at} 18:20 まで</small></div>
        <div class="cont"><div class="six">${[cover, ...d.pages].map((p, i) => `<span class="${i > 4 ? 'yet' : ''}">${pic(d, p, 100)}<small>${i ? ANGLE_LABEL[photosOf(p)[0].angleHint ?? 'front'].replace('（左向き）', ' 左').replace('（右向き）', ' 右') : '表紙'}</small></span>`).join('')}</div>
        <div class="hd" style="align-items:center"><span><b>${RECENT[1].kana}</b>　<small class="num">${RECENT[1].karte}</small><small style="display:block">6 ペアのうち 4 ペアと表紙を確認済み</small></span><button class="go">続きから</button></div></div>`;
    }
    return `<div class="hd"><h3>写真なしで始める</h3></div>
      <div class="ch"><button data-toast="手動の編集画面が開きます">${icon('plus', 18)}白紙のページ</button><button>${icon('layers', 18)}テンプレートから</button><button>${icon('grid', 18)}複数症例を並べる</button></div>
      <div class="hd"><h3>作りかけの作品</h3><button class="ln s">すべて見る</button></div>
      <div class="works">${works().map(([name, info, d]) => `<button><span class="wk">${pic(d, d.pages[0], 132)}</span><b>${name}</b><small>${info}</small></button>`).join('')}</div>`;
  };
  const last = { moriya: ['6 ペアと表紙・7 枚', '4 / 6 ペアを確認', '6 ペア・6 枚', ''], assistant: RECENT.map((r) => r.last), manual: ['フィード・3 ページ', 'ストーリー・1 ページ', '', ''] }[m];
  const list = RECENT.slice(0, m === 'assistant' ? 4 : m === 'moriya' ? 3 : 2);
  return `<header class="bar"><div class="bar-l"><b style="font-size:16px;padding-left:8px">Aligne</b></div><span></span>
      <div class="bar-r"><small>ログイン中：見本スタッフ</small><button class="ic" aria-label="Dropbox からログアウト">${icon('logout')}</button><button class="ic" aria-label="ご意見・改善の提案を送る">${icon('msg')}</button></div></header>
    <div class="top2"><nav class="ents" aria-label="作り方">${ent('moriya')}${ent('assistant')}${ent('manual')}<div class="sets"><button>院・医師</button><button data-go="manage">型</button><button>術式マスタ</button><button>テンプレート</button><button>ロゴ・素材</button></div></nav>
    <main class="desk ${first ? 'wait' : ''}">
      ${head()}
      <div style="display:grid;gap:8px"><label class="find">${icon('search', 20)}<input placeholder="カルテ番号 または 名前" aria-label="カルテ番号 または 名前" ${first ? 'disabled' : ''}></label>
      <small class="flow">患者を選ぶと　${flow.join(icon('chev', 12))}</small></div>
      <div class="hd"><h3>最近の患者</h3><span style="display:flex;gap:24px">${m === 'moriya' ? `<button class="ln s" data-toast="患者を選ばずに、依頼文だけを作る画面が開きます">${icon('text', 18)}依頼文だけ作る</button>` : ''}<button class="ln s" data-toast="端末の写真を選ぶ画面が開きます">${icon('photos', 18)}端末の写真から作る</button></span></div>
      <div class="rows" style="margin-top:-8px">${list.map((r, i) => `<button class="row" data-go="patient"><span><b>${r.kana}</b>　<small class="num" style="display:inline">${r.karte}</small><small>${r.clinic}・${r.doctor}・${esc(r.proc)}</small></span>
        <span>${r.cont && m !== 'manual' ? '<b>続きから</b>' : r.at}<small>${r.cont && m !== 'manual' ? `${r.at}・` : ''}${last[i]}</small></span></button>`).join('')}</div>
      <small class="prv">${icon('lock', 14).replace('<svg', '<svg style="vertical-align:-2px;margin-right:4px"')}写真はこの端末の中だけで処理します。作成済みの保存先は院の Dropbox だけです</small>
    </main></div>`;
}
/** ③ の作りかけの見本：同じ写真を、文字つき・上下 2 段・2 × 2 に組んだもの */
function works(): [string, string, Doc][] {
  const ink = { color: '#4a3f35', align: 'center' as const, weight: 700 as const };
  const put2 = (id: string, size: [number, number], at: Rect[], bg: string, words: [string, number, number, string?][]): Doc => {
    const src = make(builtinType(id)!).pages.flatMap(photosOf).slice(0, at.length);
    const page = newPage(size[0], size[1], bg);
    page.layers = [
      ...src.map((l, i) => ({ ...l, x: at[i][0], y: at[i][1], w: at[i][2], h: at[i][3] })),
      ...words.map(([text, y, px, color]) => newLayer('text', page, { ...ink, ...(color ? { color } : {}), text, size: px, x: 40, w: size[0] - 80, y, h: px * 1.4 })),
    ];
    return newDoc('manual', text0(words), { pages: [page] });
  };
  const text0 = (w: [string, number, number, string?][]) => w[0]?.[0] ?? '作品';
  return [
    ['鼻のカタログ', '3 ページ・今日', put2('face-pair', [1080, 1350], [[40, 240, 500, 620], [540, 240, 500, 620]], '#f3eee6', [['鼻整形カタログ', 80, 96], ['鼻尖形成・小鼻縮小', 930, 72], ['ダウンタイム 1〜2 週間', 1080, 52]])],
    ['目元のストーリー', '1 ページ・昨日', put2('part-split', [1080, 1920], [[0, 420, 1080, 534], [0, 990, 1080, 534]], '#1d2733', [['二重全切開', 170, 120, '#ffffff'], [`術後 ${when}`, 1620, 80, '#ffffff']])],
    ['向きの一覧', '1 ページ・12/12', put2('face-pair', [1080, 1080], [[0, 0, 540, 540], [540, 0, 540, 540], [0, 540, 540, 540], [540, 540, 540, 540]], '#000000', [])],
  ];
}

/* ---------- 患者・撮影回 ---------- */
function patient() {
  const ses = [['術前', count.before, true, ''], ['術直後', 12, false, ''], ['術後1W', 18, false, ''], [`術後${when}`, count.after, true, '作成済み 12/16']] as const;
  const d1 = make(builtinType('campaign')!), d2 = make(builtinType('part-pair')!);
  return `${bar('patient', 'top')}<div class="two"><main class="main">
      <div><h1>術前と術後を選ぶ</h1><small>${esc(P.proc.replace('_', '・'))}・${P.doctor}・${clinicName()}</small></div>
      <div class="rows">${ses.map(([n, c, on, m]) => `<button class="ses ${on ? 'on' : ''}" data-tick><span class="tick">${icon('check', 14)}</span><b>${n}</b><small><span class="num">${c}</span> 枚</small><span>${m ? `<small>${m}</small>` : ''}</span></button>`).join('')}</div>
      <small>術後を 2 回分以上選ぶと、写真の画面で切り替えられます</small>
    </main><aside class="side"><h3>この患者の作成済み</h3>
      <div class="made"><span class="ims">${d1.pages.map((p) => pic(d1, p, 72)).join('')}</span><span>キャンペーンの小窓<small style="display:block">術後${when}・12/16・2 枚</small></span></div>
      <div class="hr"></div>
      <div class="made"><span class="ims" style="height:40px">${pic(d2, d2.pages[0], 72)}</span><span>部位アップ・ペア<small style="display:block">術後${when}・12/16・1 枚</small></span></div>
      <small>押すと大きく表示し、そのままダウンロードできます</small>
      <div class="end"><button class="go" data-go="types">2 回分（${count.before + count.after} 枚）を読み込む</button></div></aside></div>`;
}

/* ---------- 型を選ぶ ---------- */
function typesView() {
  const list = listTypes(types, clinicId);
  const wide = innerWidth > 1100;
  const note = (t: CaseType) => {
    const l = lack(make(t));
    return l.length ? `<small class="warn">${l[0]}</small>` : '';
  };
  const n = (t: CaseType) => make(t).pages.length;
  const files = (t: CaseType) => (t.arrangement === 'split' ? `前後を別々に ${n(t)} 枚` : `前後を並べて ${n(t)} 枚`);
  const main = list.slice(0, 3), rest = list.slice(3);
  const row = (t: CaseType) => `<button class="t2" data-type="${t.id}">${typePic(t, wide ? 136 : 112, wide ? 148 : 112)}<span><b>${t.name}</b><small>${placeOf(t).where}。${placeOf(t).use}</small><small>${files(t)}・${shape(t)}</small><small>${labelWord(t)}</small>${note(t)}</span></button>`;
  const group = (a: 'split' | 'one', title: string, sub: string) => `<section><h3>${title}</h3><small>${sub}</small>${rest.filter((t) => (t.arrangement === 'split') === (a === 'split')).map(row).join('')}</section>`;
  return `${bar('types', 'patient')}<main class="main" style="flex:1">
      <div class="hd"><h1>${clinicName()}でよく使う型</h1><small>この患者の術後${when} を入れた絵です。ラベルは大きめに描いています</small></div>
      <div class="t3">${main.map((t, i) => `<button class="t1 ${i ? '' : 'first'}" data-type="${t.id}">${typePic(t, wide ? 232 : 184, wide ? 148 : 118, placeOf(t), true)}
        <span class="tx"><b>${t.name}</b><span>${placeOf(t).use}</span><small>${files(t)}・${shape(t)}</small><small>${labelWord(t)}・<span class="num">${t.w}×${t.h}</span></small>${note(t)}</span>${i ? '' : '<span class="go">この型で作る</span>'}</button>`).join('')}</div>
      <div class="hd" style="align-items:center"><h1 style="font-size:16px">ほかの型</h1><span style="display:flex;gap:24px"><button class="ln s" data-go="manage">${icon('sliders', 18)}並べ替え・隠す</button><button class="ln" data-go="edit-type">${icon('plus', 18)}型を作る</button></span></div>
      <div class="groups">${group('split', '前後を別々の写真で出す', 'Canva の写真欄が、術前と術後で分かれているとき')}${group('one', '前後を並べて 1 枚で出す', 'Canva の写真欄が 1 つのとき')}</div></main>`;
}

/* ---------- 写真 ---------- */
function photosView() {
  const us = unitsOf(doc);
  const use = us.filter((u) => !off.has(u[0].id));
  const n = use.reduce((v, u) => v + u.length, 0);
  const cell = (u: Page[]) => {
    if (u.length > 1) return u.map((p) => { const l = photosOf(p)[0]; return `<span class="ph">${pic(doc, p, 520)}<button class="hit l ${sel === l.id ? 'on' : ''}" style="width:100%" data-sel="${l.id}" aria-label="${l.role === 'before' ? '術前' : '術後'}の写真を選ぶ"></button></span>`; }).join('');
    const [b, a] = photosOf(u[0]);
    return `<span class="ph">${pic(doc, u[0], us.length > 2 ? 280 : 520)}${[b, a].map((l, i) => `<button class="hit ${i ? 'r' : 'l'} ${sel === l.id ? 'on' : ''}" data-sel="${l.id}" aria-label="${i ? '術後' : '術前'}の写真を選ぶ"></button>`).join('')}</span>`;
  };
  const unit = (u: Page[]) => {
    const on = !off.has(u[0].id);
    const miss = u.flatMap(photosOf).some((l) => !l.shotId);
    return `<section class="unit ${on ? '' : 'off'}"><div class="unit-h"><button class="ic" style="width:24px" data-use="${u[0].id}" aria-pressed="${on}" aria-label="書き出す"><span class="tick ${on ? 'on' : ''}">${icon('check', 14)}</span></button>
      <span><b>${ANGLE_LABEL[angleOf(u)]}</b>${miss ? '　<small class="warn">術後がありません</small>' : ''}</span>
      <button class="ln s" data-edit="${u[0].id}">${icon('sliders', 18)}調整</button></div><div class="shots">${cell(u)}</div></section>`;
  };
  const l0 = photosOf(doc.pages[0])[0];
  const part = l0.part;
  const pickOne = type.builtin && type.id === 'campaign';
  const common = `<h3>全部の写真</h3><div>
      ${pickOne ? `<div class="opt"><span>向き</span><select data-angle>${ANGLES.map((a) => `<option value="${a}" ${a === l0.angleHint ? 'selected' : ''}>${ANGLE_LABEL[a]}</option>`).join('')}</select></div>` : ''}
      ${part ? `<div class="opt"><span>寄る部位</span><select>${Object.values(PART_LABEL).map((v) => `<option ${v === PART_LABEL[part] ? 'selected' : ''}>${v}</option>`).join('')}</select></div>` : ''}
      <div class="opt"><span>ラベル</span>${switchHtml('lb', !!l0.label, 'ラベル')}</div>
      ${l0.label ? `<div class="opt"><span>経過の表記</span><input value="${AFTER}" aria-label="経過の表記" style="width:128px"></div>` : ''}
      <div class="opt"><span>目元ぼかし</span>${switchHtml('bl', l0.blurEyes, '目元ぼかし')}</div>
      <div class="opt"><span>背景を黒く</span>${switchHtml('bg', l0.blackBg > 0, '背景を黒く')}</div></div>
      <small>写真を押すと、入れ替えの候補が出ます</small>`;
  const chosen = () => {
    const l = findLayer(doc, sel!)!.layer as PhotoLayer;
    const r = l.role === 'before' ? before : after;
    const cands = [...r].sort((x, y) => Number(y.angle === l.angleHint) - Number(x.angle === l.angleHint)).slice(0, 6);
    return `<div class="hd"><h3>${l.role === 'before' ? '術前' : `術後${when}`}・${ANGLE_LABEL[l.angleHint ?? 'front']}</h3><button class="ic" data-sel="" aria-label="選ぶのをやめる" style="margin:-12px">${icon('close', 18)}</button></div>
      <small>同じ向きの写真が先です。押すとすぐ入れ替わります</small>
      <div class="cnd">${cands.map((s) => { const c = document.createElement('canvas'); c.width = 240; c.height = 320; c.getContext('2d')!.drawImage(s.photo, 0, 0, 240, 320); return `<button data-swap="${s.id}" class="${s.id === l.shotId ? 'on' : ''}">${put(c)}<span>${ANGLE_LABEL[s.angle].replace(/（.*/, '')}</span></button>`; }).join('')}</div>
      <button class="ln s">${icon('grid', 18)}${l.role === 'before' ? '術前' : `術後${when}`} の ${l.role === 'before' ? count.before : count.after} 枚すべてから選ぶ</button><div class="hr"></div>
      <div><div class="opt"><span>この写真のラベル</span>${switchHtml('lb1', !!l.label, 'この写真のラベル')}</div></div>
      <button class="sub" data-edit="1">${icon('sliders', 18)}位置・ぼかし・色を調整</button>`;
  };
  return `${bar('photos', 'types', `<button class="ic" aria-label="取り消す">${icon('undo')}</button><button class="ic" aria-label="やり直す" style="opacity:.3">${icon('redo')}</button>`)}
    <div class="two"><main class="main"><div class="hd"><span><h1>${type.name}</h1><small>${placeOf(type).where}。${placeOf(type).use}</small></span><small>${spec(type)}</small></div>
      <div class="units ${us.length > 2 ? 'n6' : 'n1'}">${us.map(unit).join('')}</div></main>
    <aside class="side">${sel ? chosen() : common}<div class="end">${sel ? '' : `
      <button class="ln s" data-toast="この写真の組み方を 手動で開きます。ここの内容はそのまま残ります">${icon('layers', 18)}手動で続きを編集</button>
      <button class="ln s" data-go="edit-type">${icon('star', 18)}この形を型にする</button>`}
      <button class="go" data-go="export" ${n ? '' : 'disabled'}>${n} 枚を書き出す</button></div></aside></div>`;
}

/* ---------- 調整（今の調整画面をそのまま使う） ---------- */
function adjust() {
  const u = unitsOf(doc).find((x) => x.flatMap(photosOf).some((l) => l.id === sel)) ?? unitsOf(doc)[0];
  const [b, a] = u.flatMap(photosOf);
  const word = clinics.find((c) => c.id === clinicId)?.labelWord || 'en';
  root.hidden = true;
  openEditor(document.getElementById('e')!, {
    title: ANGLE_LABEL[angleOf(u)], sub: `${type.name}・${type.w}×${type.h}`, angle: angleOf(u), cells: [b, a].map((l) => newSide(byId.get(l.shotId!)!)),
    labels: [wordOf(word, 'BEFORE'), wordOf(word, AFTER)], cols: 2, rows: 1, CW: b.w, CH: b.h, rule: 'lr', part: b.part, blurOn: b.blurEyes, colorMatch: 1, blurSize: 1,
    opts: (label) => ({ blurOn: b.blurEyes, blurStrength: 6, blurSize: 1, blackBg: true, colorMatch: 1, labels: !!b.label, afterLabel: label }),
    setColorMatch: () => {}, onDone: () => go('photos'), onCancel: () => go('photos'),
  });
}

/* ---------- 書き出し ---------- */
function exportView(done = false) {
  const fs = names(doc);
  return `${bar('export', 'photos')}<div class="two"><main class="main"><div class="hd"><h1>${type.name} ${fs.length} 枚</h1><small>JPEG・<span class="num">${type.w}×${type.h}</span></small></div>
      <div class="files ${fs.length < 3 ? 'big' : ''}">${fs.map(({ p, name }) => `<div>${pic(doc, p, 400)}<small class="num">${name}</small></div>`).join('')}</div>
      ${done ? `<div class="hr"></div><div class="ch"><button data-go="types">${icon('grid', 18)}同じ写真でほかの型も作る</button><button data-toast="手動で開きます">${icon('layers', 18)}手動で続きを編集</button><button data-go="top">TOP へ</button></div>` : ''}
    </main><aside class="side">
      <div style="display:grid;gap:8px">${done ? `<span class="ok"><span class="tick on">${icon('check', 14)}</span><b>${fs.length} 枚をダウンロードしました</b></span><span class="ok"><span class="tick on">${icon('check', 14)}</span><b>作成済みに ${fs.length} 枚保存しました</b></span><small>作成済症例画像 / ${P.doctor} / ${P.karte} / 2026-12-16_術後${when}_${type.name}</small><button class="sub" data-go="export">もう一度ダウンロード</button>`
      : `<button class="go" data-save>${icon('share', 18)}${fs.length} 枚を書き出す</button>
        <div class="opt"><span>Dropbox の作成済みにも保存<small style="display:block">2026-12-16_術後${when}_${type.name}</small></span>${switchHtml('dbx', true, 'Dropbox の作成済みにも保存')}</div>`}</div>
      <div><h3 style="padding-bottom:8px">Canva に貼る文字</h3><div class="copy">
        ${[['術式名', '鼻尖形成（クローズ法）、小鼻縮小'], ['リスク・副作用', '（術式マスタの文がここに出ます）'], ['費用', '（術式マスタの価格がここに出ます）']].map(([k, v]) => `<button data-copy="${k}"><span><small style="display:block">${k}</small>${v}</span>${icon('copy', 20)}</button>`).join('')}
        <button data-copy="3 つ"><span>3 つまとめてコピー</span>${icon('copy', 20)}</button></div></div></aside></div>`;
}

/* ---------- 型を作る・直す ---------- */
const F = { name: '池袋 カウンセリング小窓', layout: 'split' as SlotLayout, w: 424, h: 565, where: 'ストーリー', label: 'box' as 'none' | 'bl' | 'tr' | 'box', blur: false, angles: ['obliqueL', 'front'] as Angle[], all: false };
function editType() {
  // Canva の写真欄は小さいことが多いので、縦横比のまま長い辺を 1080 まで大きくして書き出す
  const k = Math.max(1, 1080 / Math.max(F.w, F.h));
  const w = Math.round(F.w * k), h = Math.round(F.h * k);
  const LB = { none: null, bl: { style: 'corner', pos: 'bl', size: 3.7, color: '#fff' }, tr: { style: 'corner', pos: 'tr', size: 3.6, color: '#fff' }, box: { style: 'box', pos: 'bl', size: 4.6, color: '#fff', bandColor: 'rgba(20,24,28,.72)' } } as const;
  const t = createType(types, { ...slotsFor(F.layout, w, h), name: F.name || '型', w, h, label: LB[F.label], blurEyes: F.blur, blackBg: 100, angles: F.angles, clinics: F.all ? [] : [clinicId] }).type;
  const d = make(t);
  const ch = (k2: string, list: [string, string, boolean][]) => `<div class="ch">${list.map(([v, l, on]) => `<button data-f="${k2}" data-v="${v}" class="${on ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const R = ['1:1', '4:5', '3:4', '2:3', '4:3', '2:1', '9:16'];
  return `<header class="bar"><div class="bar-l"><button class="ic" data-go="types" aria-label="やめる">${icon('close')}</button></div><b>型を作る</b><div class="bar-r"></div></header>
    <div class="two"><main class="main" style="padding-top:8px"><div class="form2">
      <label class="fl"><span>名前</span><input type="text" data-name value="${esc(F.name)}"></label>
      <div class="fl"><span>使う所</span>${ch('where', ['フィード', 'ストーリー', 'リール'].map((w2) => [w2, w2, F.where === w2]))}</div>
      <div class="fl"><span>写真の組み方</span>${ch('layout', (['split', 'pair', 'stack'] as SlotLayout[]).map((l) => [l, `<i class="lay ${l}"><i></i><i></i></i>${SLOT_LAYOUT_LABEL[l]}`, F.layout === l]))}</div>
      <div class="fl"><span>大きさ</span><div style="display:grid;gap:8px"><div class="ch"><label>幅 <input type="text" inputmode="numeric" data-n="w" value="${F.w}"></label><label>高さ <input type="text" inputmode="numeric" data-n="h" value="${F.h}"></label><small>Canva で写真欄を選び、「配置」に出る幅と高さ</small></div>
        ${ch('ratio', R.map((r) => { const [a, b] = r.split(':').map(Number); return [r, r, Math.abs(a / b - F.w / F.h) < 0.004]; }))}</div></div>
      <div class="fl"><span>ラベル</span>${ch('label', [['none', 'なし', F.label === 'none'], ['bl', '左下', F.label === 'bl'], ['tr', '右上', F.label === 'tr'], ['box', '箱入り', F.label === 'box']])}</div>
      <div class="fl"><span>提案する向き</span><div style="display:grid;gap:4px">${ch('angle', ANGLES.map((a) => { const i = F.angles.indexOf(a); return [a, `${i >= 0 ? `<span class="num">${i + 1}</span>` : ''}${ANGLE_LABEL[a]}`, i >= 0]; }))}<small>押した順に並びます</small></div></div>
      <div class="fl"><span>目元ぼかし</span><div class="ch" style="min-height:40px">${switchHtml('fb', F.blur, '目元ぼかし')}<small>初めからかけておく</small></div></div>
      <div class="fl"><span>出す院</span>${ch('all', [['0', `${clinicName()}だけ`, !F.all], ['1', '全院', F.all]])}</div></div></main>
    <aside class="side"><h3>この型の絵</h3><div>${typePic(t, 232, innerWidth > 1100 ? 164 : 126, placeFor('', F.where, F.w, F.h, F.layout === 'split'), true)}</div>
      <div><div class="opt"><span>書き出す大きさ</span><span class="num">${w}×${h}</span></div><div class="opt"><span>枚数</span><span>${d.pages.length} 枚（${F.angles.map((a) => ANGLE_LABEL[a].replace(/（.*/, '')).join('・')}）</span></div></div>
      ${k > 1 ? '<small>写真欄が小さいので、縦横比はそのままで大きく書き出します</small>' : ''}
      <div class="end"><small>Dropbox の _Aligne / 型.json に保存し、同じ Dropbox を使う Mac・iPad に出ます</small><button class="go" data-savetype>型を保存</button></div></aside></div>`;
}

/* ---------- 型の並べ替え・隠す ---------- */
function manage() {
  const list = listTypes({ ...types, hiddenBuiltins: ['story-tb'] }, clinicId, { includeHidden: true });
  return `<header class="bar"><div class="bar-l"><button class="ic" data-go="types" aria-label="戻る">${icon('back')}</button></div><b>${clinicName()}の型</b><div class="bar-r"><button class="ln" data-go="edit-type" style="padding-right:8px">${icon('plus', 18)}型を作る</button></div></header>
    <main class="main" style="max-width:920px;width:100%;margin:0 auto;gap:8px"><small>上の 3 つが、型を選ぶ画面で大きく出ます。初めから入っている型は消せません（隠せます）</small>
    <div>${list.map((t, i) => { return `<div class="mrow ${t.hidden ? 'hid' : ''}"><span class="num s">${i + 1}</span>${typePic(t, 80, 92)}<span><b style="${i < 3 ? '' : 'font-weight:400'}">${t.name}</b><small style="display:block">${placeOf(t).where}。${placeOf(t).use}</small><small>${how(t)}・${shape(t)}${t.builtin ? '' : '・この院で作った型'}</small></span>
      <span class="ch">${t.builtin ? `<button>${t.hidden ? '出す' : '隠す'}</button>` : `<button data-go="edit-type">直す</button><button>消す</button>`}<button aria-label="上へ">${icon('up', 18)}</button><button aria-label="下へ">${icon('down', 18)}</button></span></div>`; }).join('')}</div></main>`;
}

/* ---------- 切り替え ---------- */
const V: Record<string, [string, () => string | void]> = {
  top: ['TOP（② を選んでいるとき）', () => top('assistant')],
  'top-first': ['TOP（初めて ② を選んだとき：院を選ぶ）', () => top('assistant', true)],
  'top-moriya': ['TOP（① を選んでいるとき）', () => top('moriya')],
  'top-manual': ['TOP（③ を選んでいるとき）', () => top('manual')],
  patient: ['患者・撮影回', patient],
  types: ['型を選ぶ', typesView],
  photos: ['写真：前後を別々に出す型', photosView],
  'photos-swap': ['写真：6 ペアの型で 1 枚を入れ替える', () => {
    if (type.id !== 'face-pair') setType('face-pair');
    sel ??= photosOf(unitsOf(doc)[1][0])[1].id;
    return photosView();
  }],
  adjust: ['調整（今の調整画面をそのまま使う）', adjust],
  export: ['書き出し（押す前）', () => exportView()],
  'export-done': ['書き出し（押した後）', () => exportView(true)],
  'edit-type': ['型を作る', editType],
  manage: ['型の並べ替え・隠す', manage],
};
let view = '';
const go = (v: string) => (location.hash === `#${v}` ? draw() : (location.hash = v));
function draw() {
  const v = location.hash.slice(1);
  if (!V[v]) return index();
  if (v !== view && v === 'photos') sel = null;
  view = v;
  root.hidden = false;
  document.getElementById('e')!.replaceChildren();
  queue = [];
  const html = V[v][1]();
  if (typeof html !== 'string') return;
  root.innerHTML = html;
  root.querySelectorAll<HTMLElement>('[data-cv]').forEach((i) => {
    const c = queue[Number(i.dataset.cv)];
    i.replaceWith(c);
  });
  bind();
}
function bind() {
  const on = (q: string, f: (b: HTMLElement) => void) => root.querySelectorAll<HTMLElement>(q).forEach((b) => b.addEventListener('click', () => f(b)));
  on('[data-go]', (b) => go(b.dataset.go!));
  on('[data-toast]', (b) => toast(b.dataset.toast!));
  on('[data-mode]', (b) => go(b.dataset.mode === 'assistant' ? 'top' : `top-${b.dataset.mode}`));
  on('[data-clinic]', (b) => { clinicId = b.dataset.clinic!; go('top'); });
  on('[data-tick]', (b) => { b.classList.toggle('on'); pop(b.querySelector('.tick')!); });
  on('[data-type]', (b) => { setType(b.dataset.type!); sel = null; go('photos'); });
  on('[data-sel]', (b) => { sel = b.dataset.sel || null; draw(); });
  on('[data-use]', (b) => { const id = b.dataset.use!; off.has(id) ? off.delete(id) : off.add(id); draw(); });
  on('[data-swap]', (b) => { doc = swapShot(doc, sel!, b.dataset.swap!); draw(); });
  on('[data-edit]', (b) => { sel ??= photosOf(doc.pages.find((p) => p.id === b.dataset.edit)!)[0].id; go('adjust'); });
  on('[data-save]', (b) => void sendButton(b as HTMLButtonElement, () => new Promise((r) => setTimeout(r, 700)), '書き出しました').then(() => setTimeout(() => go('export-done'), 700)));
  on('[data-copy]', (b) => toast(`${b.dataset.copy}をコピーしました`));
  on('[data-savetype]', () => { toast('型を保存しました'); go('types'); });
  on('[data-f]', (b) => {
    const v = b.dataset.v!;
    if (b.dataset.f === 'layout') F.layout = v as SlotLayout;
    if (b.dataset.f === 'where') F.where = v;
    if (b.dataset.f === 'label') F.label = v as typeof F.label;
    if (b.dataset.f === 'all') F.all = v === '1';
    if (b.dataset.f === 'ratio') { const [x, y] = v.split(':').map(Number); F.h = Math.round((F.w * y) / x); }
    if (b.dataset.f === 'angle') { const a = v as Angle; F.angles = F.angles.includes(a) ? (F.angles.length > 1 ? F.angles.filter((x) => x !== a) : F.angles) : [...F.angles, a]; }
    draw();
  });
  root.querySelectorAll<HTMLInputElement>('[data-n]').forEach((i) => (i.onchange = () => { F[i.dataset.n as 'w' | 'h'] = Math.min(4000, Math.max(100, Number(i.value) || 1080)); draw(); }));
  root.querySelectorAll<HTMLInputElement>('[data-name]').forEach((i) => (i.onchange = () => (F.name = i.value)));
  root.querySelectorAll<HTMLSelectElement>('[data-angle]').forEach((i) => (i.onchange = () => { doc = docFromType(type, shots, { clinicId, afterLabel: AFTER, angles: [i.value as Angle] }); draw(); }));
  root.querySelectorAll<HTMLElement>('.m-switch').forEach((s) => bindSwitch(s, (v) => {
    const ids = doc.pages.flatMap(photosOf).map((l) => l.id);
    if (s.id === 'bl') doc = updateLayers(doc, ids, { blurEyes: v });
    else if (s.id === 'bg') doc = updateLayers(doc, ids, { blackBg: v ? 100 : 0 });
    else if (s.id === 'fb') F.blur = v;
    else return;
    draw();
  }));
}
function index() {
  // 実写真は 1 回の解析に時間がかかるので、一覧では題名だけを並べる
  const links = [['', '描いた顔'], ...Object.keys(REAL_SETS).map((k) => [k, `実写真 ${k}`])].map(([k, l]) => `<a class="${k === realSet ? 'on' : ''}" href="${k ? `?real=${k}` : location.pathname}">${l}</a>`).join('');
  root.innerHTML = `<div class="idx"><h1>② アシスタントと TOP の画面案</h1><nav>${links}</nav><small>${realSet ? '題名を押すと、手元の写真を解析してから開きます。testdata がない Mac では描いた顔になります' : '左が Mac（1280×800）、右が iPad 横（1024×768）。題名を押すと大きく開いて操作できます。写真は描いた仮の顔、患者は架空です'}</small>${Object.entries(V).map(([k, [t]]) =>
    `<section><h3><a href="#${k}" style="color:inherit">${t}</a></h3>${realSet ? '' : `<div class="fr">${[[1280, 800], [1024, 768]].map(([w, h]) => `<div style="width:${w / 2}px;height:${h / 2}px"><iframe loading="lazy" src="#${k}" width="${w}" height="${h}" title="${t}"></iframe></div>`).join('')}</div>`}</section>`).join('')}</div>`;
}
addEventListener('hashchange', () => (realSet && indexOnly ? location.reload() : draw()));
if (realSet && !indexOnly && !real) toast('testdata が見つからないので、描いた顔で出しています');
// 撮影と確認のため：実写真が型に入った結果（写真そのものは含まない）
Object.assign(window, { labInfo: () => ({ real: !!real, angles: { before: before.map((s) => (s.skip ? 'skip' : s.angle)), after: after.map((s) => (s.skip ? 'skip' : s.angle)) }, check: [...before, ...after].filter((s) => s.a.needsCheck).length, lack: listTypes(types, clinicId).map((x) => [x.name, lack(make(x))]) }),
  // 出た絵の写真欄ごとに顔を探し直し、枠の中の位置を数字で返す（絵を見ずに確かめるため）
  labFit: () => listTypes(types, clinicId).map((x) => [x.name, make({ ...x, label: null }).pages.flatMap((p) => photosOf(p).map((l) => {
    const [c, full] = [document.createElement('canvas'), renderPage(p, ctx, {})];
    [c.width, c.height] = [Math.round(l.w), Math.round(l.h)];
    c.getContext('2d')!.drawImage(full, -l.x, -l.y);
    const f = analyze(c), src = byId.get(l.shotId!)!;
    const pc = (n: number, all: number) => Math.round((n / all) * 100);
    return { role: l.role, want: l.angleHint, got: src.angle, check: src.a.needsCheck, found: f.faceFound, top: pc(f.top, c.height), chin: pc(f.chin, c.height), cx: pc(f.cx, c.width) };
  }))]) });
draw();
