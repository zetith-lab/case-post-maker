/**
 * 作品の描画（src/doc/render.ts）の確認用ページ。開発サーバーで /lab/doc.html を開く。
 * 本番のビルドには入らない。患者の写真は使わない（顔は canvas で描いた仮のもの）。
 */
import type { Angle, Shot } from '../src/classify';
import type { Analysis } from '../src/detect';
import { loadLogo, LOGO_SHAPES } from '../src/finish';
import { newSide, renderPair, type Options } from '../src/render';
import { exportDoc, missingSources, zipFiles } from '../src/doc/export';
import { renderPage, type LogoLayerEx } from '../src/doc/render';
import { measureText } from '../src/doc/text';
import { NO_TONE, type Doc, type Layer, type Page, type PhotoLayer, type PhotoSource, type RenderCtx, type ShapeLayer, type TextLayer } from '../src/doc/types';

/* ---------- 仮の顔（大きさ・位置・傾き・明るさを変えられる） ---------- */
function fakeFace(o: { cx: number; cy: number; r: number; rot: number; skin: string; L: number }): PhotoSource {
  const w = 900, h = 1200;
  const photo = document.createElement('canvas');
  photo.width = w;
  photo.height = h;
  const c = photo.getContext('2d')!;
  c.fillStyle = '#15161a';
  c.fillRect(0, 0, w, h);
  const a = (o.rot * Math.PI) / 180;
  const P = (x: number, y: number) => ({ x: o.cx + (x * Math.cos(a) - y * Math.sin(a)) * o.r, y: o.cy + (x * Math.sin(a) + y * Math.cos(a)) * o.r });
  c.save();
  c.translate(o.cx, o.cy);
  c.rotate(a);
  c.scale(o.r, o.r);
  const el = (x: number, y: number, rx: number, ry: number, f: string) => ((c.fillStyle = f), c.beginPath(), c.ellipse(x, y, rx, ry, 0, 0, 7), c.fill());
  el(0, -0.25, 1.0, 1.25, '#3a2a22');
  c.fillStyle = o.skin;
  c.fillRect(-0.35, 0.8, 0.7, 1);
  el(0, 2.5, 1.6, 0.9, '#dfe3e8');
  el(0, 0, 0.8, 1.15, o.skin);
  for (const s of [-1, 1]) (el(s * 0.33, -0.1, 0.16, 0.07, '#fff'), el(s * 0.33, -0.1, 0.07, 0.07, '#2a1a12'), el(s * 0.33, -0.3, 0.2, 0.03, '#4a342a'));
  el(0, 0.28, 0.1, 0.06, '#b57f68');
  el(0, 0.62, 0.24, 0.07, '#b0484e');
  c.restore();
  // 位置合わせに使う点だけ、本物と同じ番号に置く
  const lm = new Float32Array(478 * 2);
  for (let i = 0; i < 478; i++) {
    const t = (i / 478) * Math.PI * 2, p = P(0.8 * Math.cos(t), 1.15 * Math.sin(t));
    lm.set([p.x, p.y], i * 2);
  }
  const pts: Record<number, [number, number]> = {
    33: [-0.49, -0.1], 133: [-0.17, -0.1], 362: [0.17, -0.1], 263: [0.49, -0.1], 168: [0, -0.1], 6: [0, 0], 197: [0, 0.08], 1: [0, 0.25], 2: [0, 0.34],
    98: [-0.1, 0.3], 327: [0.1, 0.3], 61: [-0.24, 0.62], 291: [0.24, 0.62], 13: [0, 0.6], 14: [0, 0.64], 152: [0, 1.15], 199: [0, 1.0],
    70: [-0.53, -0.3], 105: [-0.3, -0.34], 300: [0.53, -0.3], 334: [0.3, -0.34], 159: [-0.33, -0.17], 145: [-0.33, -0.03], 386: [0.33, -0.17], 374: [0.33, -0.03],
  };
  for (const [i, [x, y]] of Object.entries(pts)) {
    const p = P(x, y);
    lm.set([p.x, p.y], Number(i) * 2);
  }
  const eye = (s: number) => ({ cx: P(s * 0.33, -0.1).x, cy: P(s * 0.33, -0.1).y, rx: o.r * 0.22, ry: o.r * 0.12 });
  const mw = 90, mh = 120;
  const mask = new Uint8ClampedArray(mw * mh);
  for (let y = 0; y < mh; y++)
    for (let x = 0; x < mw; x++) {
      const dx = (x * 10 - o.cx) / o.r, dy = (y * 10 - o.cy) / o.r;
      if (Math.hypot(dx / 1.1, (dy + 0.1) / 1.45) < 1 || (dy > 0.8 && Math.abs(dx) < 1.6)) mask[y * mw + x] = 255;
    }
  const analysis: Analysis = {
    w, h, faceFound: true, top: o.cy - o.r * 1.5, chin: P(0, 1.15).y, cx: o.cx, faceW: o.r * 1.6, eyes: [eye(-1), eye(1)], needsCheck: false,
    mask, conf: mask, maskW: mw, maskH: mh, blackPoint: 30, yaw: 0, pitch: 5, poseSource: 'matrix',
    box: { x: o.cx - o.r * 0.8, y: o.cy - o.r, w: o.r * 1.6, h: o.r * 2.1 }, headW: o.r * 2, lm, kp: [], skin: { L: o.L, a: 14, b: 18, sL: 6, sa: 3, sb: 3, n: 1000 },
  };
  return { photo, analysis };
}

const photos: Record<string, PhotoSource> = {
  b: fakeFace({ cx: 420, cy: 520, r: 230, rot: 4, skin: '#b98a72', L: 61 }),
  a: fakeFace({ cx: 500, cy: 600, r: 290, rot: -5, skin: '#e2b59b', L: 77 }),
};
// 顔のない写真（解析なし）
{
  const c = document.createElement('canvas');
  c.width = 800;
  c.height = 500;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 800, 500);
  gr.addColorStop(0, '#7fb2c9');
  gr.addColorStop(1, '#f2d6a2');
  g.fillStyle = gr;
  g.fillRect(0, 0, 800, 500);
  g.strokeStyle = '#fff';
  g.lineWidth = 6;
  g.beginPath();
  g.arc(400, 250, 200, 0, 7);
  g.stroke();
  photos.n = { photo: c, analysis: null };
}
// 高解像度の代わり（2 倍の大きさの同じ絵）
for (const k of ['a', 'b']) {
  const s = photos[k];
  const f = document.createElement('canvas');
  f.width = s.photo.width * 2;
  f.height = s.photo.height * 2;
  f.getContext('2d')!.drawImage(s.photo, 0, 0, f.width, f.height);
  s.full = f;
}

/* ---------- 部品 ---------- */
let n = 0;
const box = (x: number, y: number, w: number, h: number) => ({ id: `l${n++}`, x, y, w, h, rot: 0, opacity: 1 });
const photo = (x: number, y: number, w: number, h: number, o: Partial<PhotoLayer> = {}): PhotoLayer => ({
  ...box(x, y, w, h), kind: 'photo', shotId: null, role: 'single', adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 }, blurEyes: false, blackBg: 0, colorMatch: 1,
  tone: { ...NO_TONE }, label: null, radius: 0, border: null, ...o,
});
const text = (x: number, y: number, w: number, h: number, t: string, o: Partial<TextLayer> = {}): TextLayer => ({
  ...box(x, y, w, h), kind: 'text', text: t, font: 'sans', size: 36, color: '#222222', weight: 500, align: 'left', vertical: false, lineHeight: 1.5, letterSpacing: 0, band: null, bullet: 'none', ...o,
});
const shape = (x: number, y: number, w: number, h: number, s: ShapeLayer['shape'], o: Partial<ShapeLayer> = {}): ShapeLayer => ({
  ...box(x, y, w, h), kind: 'shape', shape: s, fill: null, stroke: { width: 6, color: '#8a5a44' }, radius: 0, ...o,
});
const logo = (x: number, y: number, w: number, h: number, id: string, color?: string): LogoLayerEx => ({ ...box(x, y, w, h), kind: 'logo', logoId: id, color });
const page = (w: number, h: number, bg: string | null, layers: Layer[]): Page => ({ id: `p${n++}`, w, h, bg, layers });
const label = (t: string, style: 'corner' | 'band' | 'box', pos: PhotoLayer['label'] extends infer L ? (L extends { pos: infer P } ? P : never) : never, size = 3.6, bandColor?: string) => ({ text: t, style, pos, size, color: '#ffffff', bandColor });
const pair = { pairId: 'p1', blurEyes: true, blackBg: 100 };

const KIN = '「お手術内容」は、（切開リフト）と、ヒアルロン酸注入です。ダウンタイムは約2週間。AFTER 6M の経過をご覧ください！';
const pages: Page[] = [
  // 1: 前後ペア・見出し・✓ の一覧
  page(1080, 1350, '#efe6dc', [
    text(60, 50, 960, 110, '鼻整形カタログ', { font: 'serif', size: 64, weight: 700, align: 'center', color: '#ffffff', band: { color: '#8a5a44', padding: 12, radius: 14 } }),
    shape(60, 190, 960, 330, 'rect', { fill: '#ffffff', stroke: { width: 3, color: '#d8c3b2' }, radius: 28 }),
    text(90, 215, 900, 280, '鼻尖形成（クローズ法）\n鼻中隔延長（肋軟骨）とても長い術式名なので折り返してぶら下がりも確かめます\n小鼻縮小', { bullet: 'check', size: 38, lineColors: { 2: '#c0392b' } }),
    photo(0, 560, 535, 790, { shotId: 'b', role: 'before', ...pair, label: label('BEFORE', 'corner', 'bl') }),
    photo(545, 560, 535, 790, { shotId: 'a', role: 'after', ...pair, label: label('AFTER 6M', 'corner', 'bl') }),
    shape(505, 915, 70, 110, 'chevron', { stroke: { width: 12, color: '#ffffff' } }),
  ]),
  // 2: 縦書き
  page(1080, 1350, '#ffffff', [
    text(560, 50, 460, 600, KIN, { vertical: true, font: 'serif', size: 44 }),
    text(60, 50, 460, 600, KIN, { vertical: true, size: 44, align: 'justify' }),
    text(900, 700, 120, 600, 'ハイフ〜リフト', { vertical: true, size: 60, weight: 700, color: '#fff', align: 'center', band: { color: '#2c6e63', padding: 16, radius: 20 } }),
    text(700, 700, 170, 600, '鼻尖形成\n小鼻縮小、ちょっと', { vertical: true, size: 48, bullet: 'check', lineColors: { 1: '#c0392b' } }),
    text(500, 700, 170, 600, '『術後10日』…\n―― お・わ・り', { vertical: true, size: 48, font: 'serif', align: 'right' }),
    text(330, 700, 140, 600, '間隔をあける。\n（ABC）100％!?', { vertical: true, size: 44, letterSpacing: 10 }),
    text(60, 700, 240, 600, 'きゅっと\nシャープ', { vertical: true, size: 100, weight: 900, color: '#ffffff', stroke: { width: 8, color: '#b0484e' } }),
  ]),
  // 3: 横書きのいろいろ
  page(1080, 1350, '#f7f7f5', [
    text(40, 40, 480, 300, KIN, { size: 32 }),
    text(560, 40, 480, 300, KIN, { size: 32, align: 'justify', font: 'serif' }),
    text(40, 370, 480, 120, '右そろえ\nright', { align: 'right' }),
    text(560, 370, 480, 120, '文字の間隔 SPACING', { letterSpacing: 8, align: 'center' }),
    text(40, 520, 1000, 130, '縁取りの文字 6M', { size: 90, weight: 900, color: '#fff', stroke: { width: 8, color: '#8a5a44' }, align: 'center' }),
    text(40, 680, 480, 260, '担当医からのコメント。箱の中で折り返して、上下の中央にそろいます。', { size: 32, band: { color: '#ffffff', padding: 30, radius: 24 } }),
    text(560, 680, 480, 260, '点の一覧\n\nsupercalifragilisticexpialidocious-long-word', { size: 34, bullet: 'dot' }),
    text(90, 1010, 420, 90, '回転・半透明', { size: 48, rot: -12, opacity: 0.5, align: 'center', color: '#fff', band: { color: '#c0392b', padding: 10, radius: 45 } }),
    text(560, 980, 480, 60, '見えない文字', { hidden: true }),
    logo(560, 980, 440, 90, 'yoko', '#8a5a44'),
    logo(560, 1100, 200, 200, 'tate3', '#111111'),
    logo(800, 1100, 240, 200, 'brand'),
    shape(40, 1150, 480, 160, 'rect', { fill: '#333', stroke: null, radius: 80 }),
    logo(90, 1180, 380, 100, 'yoko'),
  ]),
  // 4: 図形・画像・空の写真欄・部位の寄り・tone・表記の形
  page(1080, 1350, '#ffffff', [
    photo(30, 30, 330, 240, { role: 'before' }),
    photo(375, 30, 330, 240, { shotId: 'n', radius: 40, border: { width: 8, color: '#8a5a44' }, label: label('術前', 'band', 'bc') }),
    photo(720, 30, 330, 240, { shotId: 'n', adjust: { zoom: 1.5, dx: 0.1, dy: 0, rot: 15 }, label: label('施術後', 'box', 'tr', 3.6, '#c0392b') }),
    photo(30, 290, 505, 260, { shotId: 'b', role: 'before', pairId: 'eye', part: 'eyes', label: label('before', 'box', 'tl', 3) }),
    photo(545, 290, 505, 260, { shotId: 'a', role: 'after', pairId: 'eye', part: 'eyes', label: label('after 6M', 'box', 'tl', 3, '#b0484e') }),
    photo(30, 570, 250, 320, { shotId: 'b', role: 'before', pairId: 't', blackBg: 100, tone: { brightness: 40, contrast: 20, saturation: -30, warmth: 40 }, label: label('tone', 'corner', 'tr', 3) }),
    photo(290, 570, 250, 320, { shotId: 'a', role: 'after', pairId: 't', blackBg: 100, label: label('tone（同じ値）', 'corner', 'bc', 3) }),
    photo(560, 570, 480, 320, { shotId: 'a', rot: 5, opacity: 0.6, border: { width: 10, color: '#2c6e63' } }),
    { ...box(30, 920, 240, 240), kind: 'image', src: 'pic', clip: 'circle', radius: 0, border: { width: 10, color: '#e5b567' } },
    { ...box(290, 920, 240, 240), kind: 'image', src: 'pic', clip: 'rounded', radius: 40, border: { width: 10, color: '#2c6e63' } },
    { ...box(550, 920, 240, 240), kind: 'image', src: 'pic', clip: 'square', radius: 0, border: null },
    { ...box(810, 920, 240, 240), kind: 'image', src: 'pic', clip: 'none', radius: 0, border: { width: 4, color: '#111' } },
    shape(30, 1190, 150, 110, 'rect', { fill: '#f2d6a2', radius: 24 }),
    shape(200, 1190, 150, 110, 'ellipse', { fill: '#cfe3dc' }),
    shape(370, 1190, 180, 110, 'line'),
    shape(570, 1190, 180, 110, 'arrow'),
    shape(770, 1190, 120, 110, 'arrow', { rot: 90 }),
    shape(930, 1190, 60, 110, 'chevron', { stroke: null, fill: '#c0392b' }),
  ]),
];
const doc: Doc = { v: 1, id: 'd', name: '確認/用', pages, from: { mode: 'manual' }, createdAt: '', updatedAt: '' };

/* ---------- 描いて確かめる ---------- */
const logos = new Map(await Promise.all(LOGO_SHAPES.map(async (s) => [s.id, (await loadLogo('/', s.id)) ?? undefined] as const)));
const ctx: RenderCtx = { photo: (id) => photos[id], image: (s) => (s === 'pic' ? photos.n.photo : undefined), logo: (id) => logos.get(id) };

const out: string[] = [];
const bits = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
const maxDiff = (p: HTMLCanvasElement, q: HTMLCanvasElement) => {
  if (p.width !== q.width || p.height !== q.height) return NaN;
  const x = bits(p), y = bits(q);
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i]));
  return m;
};

// 今の比較ペア（render.ts の renderPair）と同じ絵になるか
for (const [name, lay, W, H, part, adj] of [
  ['左右 1080×1012', 'lr', 1080, 1012, null, { zoom: 1, dx: 0, dy: 0, rot: 0 }],
  ['上下 1080×1080', 'tb', 1080, 1080, null, { zoom: 1, dx: 0, dy: 0, rot: 0 }],
  ['左右・目元の寄り', 'lr', 1080, 1012, 'eyes', { zoom: 1, dx: 0, dy: 0, rot: 0 }],
  ['左右・術後を動かす', 'lr', 1080, 1012, null, { zoom: 1.2, dx: 0.05, dy: -0.03, rot: 3 }],
] as const) {
  const shot = (id: string) => ({ photo: photos[id].photo, full: photos[id].full, a: photos[id].analysis!, angle: 'front' as Angle }) as Shot;
  const before = newSide(shot('b')), after = newSide(shot('a'));
  after.adj[lay] = { ...adj };
  const o: Options = {
    blurOn: true, blurStrength: 6, blurSize: 1, blackBg: true, colorMatch: 1, labels: true, afterLabel: 'AFTER 6M',
  };
  const old = renderPair({ angle: 'front', before, after, part }, lay, { ...o, size: { w: W, h: H } });
  const cw = lay === 'lr' ? W / 2 : W, ch = lay === 'lr' ? H : H / 2;
  const fs = Math.round(Math.min(cw, ch) * (lay === 'lr' ? 0.07 : 0.075));
  const size = (fs / Math.min(W, H)) * 100, pos = lay === 'lr' ? 'bl' : 'tl';
  const p = page(W, H, null, [
    photo(0, 0, cw, ch, { shotId: 'b', role: 'before', ...pair, part, label: label('BEFORE', 'corner', pos, size) }),
    photo(lay === 'lr' ? cw : 0, lay === 'lr' ? 0 : ch, cw, ch, { shotId: 'a', role: 'after', ...pair, part, adjust: { ...adj }, label: label('AFTER 6M', 'corner', pos, size) }),
  ]);
  // 写真だけ（表記なし）と、表記つきの両方を比べる
  const oldPlain = renderPair({ angle: 'front', before, after, part }, lay, { ...o, labels: false, size: { w: W, h: H } });
  const plain: Page = { ...p, layers: p.layers.map((l) => ({ ...l, label: null }) as PhotoLayer) };
  out.push(`今の比較ペアとの差（${name}）: 写真 ${maxDiff(oldPlain, renderPage(plain, ctx, { final: true }))} / 表記つき ${maxDiff(old, renderPage(p, ctx, { final: true }))}（最大 255）`);
}

// 前後が別々のページにあるとき（1 枚ずつの書き出し）も、同じページにあるときと同じ絵になるか
{
  const two = page(540, 1012, null, [photo(0, 0, 540, 1012, { shotId: 'a', role: 'after', ...pair })]);
  const one = page(540, 1012, null, [photo(0, 0, 540, 1012, { shotId: 'b', role: 'before', ...pair, hidden: true }), ...two.layers]);
  const first = page(540, 1012, null, [photo(0, 0, 540, 1012, { shotId: 'b', role: 'before', ...pair })]);
  const same = renderPage(one, ctx, { final: true });
  out.push(`前後が別のページ: 差 ${maxDiff(same, renderPage(two, ctx, { final: true, pages: [first, two] }))}（相手を渡さないと ${maxDiff(same, renderPage(two, ctx, { final: true }))}）`);
}

const holder = document.querySelector('#pages')!;
pages.forEach((p, i) => {
  const t0 = performance.now();
  const c = renderPage(p, ctx, { scale: 0.75 });
  const t1 = performance.now();
  renderPage(p, ctx, { scale: 0.75 });
  out.push(`ページ ${i + 1}: 初回 ${(t1 - t0).toFixed(0)}ms / 2 回目 ${(performance.now() - t1).toFixed(0)}ms`);
  const f = document.createElement('figure');
  f.append(c);
  holder.append(f);
});

const jpg = await exportDoc(doc, ctx, 'image/jpeg');
const png = await exportDoc(doc, ctx, 'image/png');
const zip = await zipFiles([...png, ...png.slice(0, 1)]);
const { unzipSync } = await import('fflate');
const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
const bm = await createImageBitmap(png[0].blob);
out.push(`書き出し: ${jpg.map((f) => `${f.name} ${f.blob.type} ${Math.round(f.blob.size / 1024)}KB`).join('、')}`);
out.push(`ZIP の中: ${Object.keys(files).join('、')}（1 枚目 ${bm.width}×${bm.height}）`);
out.push(`足りないもの: ${JSON.stringify(missingSources(doc, ctx))}`);
out.push(`文字の大きさ: ${JSON.stringify(measureText(pages[1].layers[0] as TextLayer))} ${JSON.stringify(measureText(pages[2].layers[0] as TextLayer))}`);
document.querySelector('#log')!.textContent = out.join('\n');
document.title = '完了';
