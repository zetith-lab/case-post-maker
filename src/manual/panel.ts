/** 右の設定欄。選んだレイヤーの種類ごとの項目だけを出す。何も選んでいなければページの設定 */
import { NO_TONE } from '../doc/types';
import type { Layer, LogoLayer, Page, PenKind, PenLayer, PhotoLayer, TextLayer } from '../doc/types';
import { COLORS, FONTS, LOGO_SHAPES } from '../finish';
import { blurEllipses, BLUR_STRENGTH, eyeBase, eyeRef, setEllipses } from '../doc/model';
import type { EyeTune } from '../doc/model';
import { photoMatrix } from '../doc/render';
import { PART_LABEL, scaleOf } from '../render';
import type { Part } from '../render';
import { esc, ic } from './dom';
import { aabb, canFlip, fitText, flipAbout, group, isLight, isLine, layPair, mapLayers, moveBy, normDeg, pairOf, reorder, resizePage, rotateAbout, setEdge, stacked, toneUsed, uid, ungroup, union } from './ops';
import type { Order } from './ops';
import type { Ed } from './state';
import { newLayer } from './deps';
import { DASH, END_L, END_R, MARKER_SEE, maxWidth, PEN_COLORS, PEN_NAME, SMOOTH } from './penbar';
import { EYE_MAX, EYE_MIN } from './stage';
import './panel.css';

/** 1 枚の写真に置けるぼかしの数 */
const BLUR_MAX = 8;
import { dialHtml, setDial } from '../ui/dial';
import { switchHtml } from '../ui/motion';

/** ロゴの色は types.ts にまだ無いが、描画側（src/doc/render.ts）は color があれば使う */
export type LogoLayerEx = LogoLayer & { color?: string };

export const SIZES = [
  { w: 1080, h: 1350, label: 'Instagram 縦', note: '4:5' },
  { w: 1080, h: 1080, label: '正方形', note: '1:1' },
  { w: 1080, h: 1920, label: 'ストーリーズ', note: '9:16' },
];
const MORE_FONTS = [
  { label: '游明朝', css: '"Yu Mincho", "YuMincho", "Hiragino Mincho ProN", serif' },
  { label: '丸ゴシック', css: '"Hiragino Maru Gothic ProN", "Hiragino Sans", sans-serif' },
  { label: '筆記体', css: '"Snell Roundhand", "Savoye LET", cursive' },
  { label: 'Didot', css: 'Didot, "Bodoni 72", "Hiragino Mincho ProN", serif' },
];
const SHAPE_NAME = { rect: '四角', ellipse: '丸', triangle: '三角', line: '線', arrow: '矢印', chevron: '›' } as const;
export function layerName(l: Layer): string {
  if (l.name) return l.name;
  if (l.kind === 'text') return l.text.trim().split('\n')[0].slice(0, 20) || 'テキスト';
  if (l.kind === 'photo') return `症例写真${l.role === 'before' ? '：術前' : l.role === 'after' ? '：術後' : ''}`;
  if (l.kind === 'shape') return `図形：${SHAPE_NAME[l.shape]}`;
  if (l.kind === 'pen') return l.arch ? '曲線' : `ペン：${PEN_NAME[l.pen]}`;
  if (l.kind === 'logo') return `ロゴ：${LOGO_SHAPES.find((s) => s.id === l.logoId)?.label ?? ''}`;
  return '画像';
}

export interface PanelHooks {
  pickPhoto(id: string): void;
  pickImage(forPage: boolean, replace?: string): void;
  duplicate(): void;
  remove(): void;
  startText(id: string): void;
  toast(msg: string): void;
}
type Val = string | number | boolean | null;
const get = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (a == null ? a : (a as Record<string, unknown>)[k]), o);
function put<T>(o: T, path: string, v: unknown): T {
  const [k, ...r] = path.split('.');
  const src = o as Record<string, unknown>;
  return { ...src, [k]: r.length ? put(src[k] ?? {}, r.join('.'), v) : v } as T;
}

const OPEN_KEY = 'aligne-manual-panel-v2';

export function makePanel(ed: Ed, el: HTMLElement, hook: PanelHooks) {
  /** 見出しの開閉。選んだものの種類ごとに覚える（次に開いたときも同じ） */
  let opened: Record<string, boolean> = {};
  try {
    opened = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') ?? {};
  } catch {
    /* 初めの状態で開く */
  }
  /** 今出している設定の種類（photo / text / … / page / mix。複数選んでいるときは頭に many-） */
  let scope = 'page';
  let pageScope: 'one' | 'all' = 'all';
  let pageFit = true;
  let localFonts: string[] = [];

  /* ---------- 部品 ---------- */
  /** 目的ごとのまとまり。now = 閉じていても見える「今の設定」（HTML） */
  const sec = (key: string, icon: string, title: string, note: string, now: string, body: string, open = false) =>
    `<details class="mn-cat" data-sec="${key}" ${opened[`${scope}:${key}`] ?? (open && (key === 'many' || !scope.startsWith('many-'))) ? 'open' : ''}><summary><span class="mn-cat-i">${ic(icon, 20)}</span><span class="mn-cat-t"><b>${title}</b><small>${note}</small></span><span class="mn-cat-n">${now}</span>${ic('chev', 14)}</summary><div class="mn-sec-b">${body}</div></details>`;
  /** 2 回タップで戻す値（調整なしの状態がはっきりしているものだけ） */
  const homeOf = (f: string) => (/^(adjust\.zoom|opacity|band\.opacity|lineSizes\.\d+)$/.test(f) ? 100 : /^(adjust\.rot|tone\.\w+|letterSpacing|radius|blackBg)$/.test(f) ? 0 : undefined);
  /** k = 表示する値 ÷ 中の値（% で見せるときは 100） */
  const slider = (label: string, f: string, v: number, min: number, max: number, step = 1, k = 1, unit = '') =>
    `<div class="mn-row sl"><span>${label}</span>${dialHtml(`data-f="${f}" data-k="${k}"`, { min, max, step, value: v * k, label, home: homeOf(f) })}
     <label class="mn-num"><input type="number" inputmode="decimal" data-f="${f}" data-k="${k}" step="${step}" value="${fmt(v * k)}" aria-label="${label}の数値">${unit ? `<small>${unit}</small>` : ''}</label></div>`;
  const num = (label: string, f: string, v: number) =>
    `<label class="mn-num lab"><small>${label}</small><input type="number" inputmode="decimal" data-f="${f}" data-k="1" value="${fmt(v)}" aria-label="${label}"></label>`;
  const fmt = (v: number) => String(Math.round(v * 10) / 10);
  const colors = (label: string, f: string, v: string | null | undefined, none = '', list = COLORS) => {
    const cur = (v ?? '').toLowerCase();
    const has = list.includes(cur);
    const hex = /^#[0-9a-f]{6}$/.test(cur) ? cur : '#ffffff';
    return `<div class="mn-row col"><span>${label}</span><div class="mn-sws" role="group" aria-label="${label}">${none ? `<button class="mn-sw none ${v == null ? 'on' : ''}" data-set="${f}" data-v="null" aria-label="${none}" title="${none}"></button>` : ''}
      ${list.map((c) => `<button class="mn-sw ${cur === c ? 'on' : ''}" style="background:${c}" data-set="${f}" data-v='"${c}"' aria-label="色 ${c}"></button>`).join('')}
      <label class="mn-sw pick ${v && !has ? 'on' : ''}" style="${v && !has ? `background:${esc(v)}` : ''}" title="ほかの色">${v && !has ? '' : ic('plus', 14)}<input type="color" data-f="${f}" value="${hex}" aria-label="${label}：ほかの色"></label></div></div>`;
  };
  const seg = (label: string, f: string, v: Val | undefined, opts: [Val, string, string?][]) =>
    `<div class="mn-row"><span>${label}</span><div class="mn-seg" role="group" aria-label="${label}">${opts
      .map(([x, t, tip]) => `<button class="${x === v ? 'on' : ''}" aria-pressed="${x === v}" data-set="${f}" data-v='${esc(JSON.stringify(x))}' ${tip ? `aria-label="${tip}" title="${tip}"` : ''}>${t}</button>`)
      .join('')}</div></div>`;
  const tgl = (label: string, key: string, on: boolean, note = '') =>
    `<label class="mn-tgl"><span>${label}${note ? `<small>${note}</small>` : ''}</span>${switchHtml(`mn-t-${key}`, on, label).replace('<button', `<button data-t="${key}"`)}</label>`;
  /** 今直している目の値（両目一緒なら 1 つ目） */
  const tuneNow = (l: Layer | undefined) => {
    const T = l?.kind === 'photo' ? ed.tunes(l) : [];
    return T[(T.length && ed.eyeOf(l as PhotoLayer)) || 0];
  };
  const act = (a: string, icon: string, label: string, text = '', off = false) =>
    `<button class="${text ? 'mn-chip' : 'mn-ib sm'}" data-a="${a}" aria-label="${label}" title="${label}" ${off ? 'disabled' : ''}>${icon ? ic(icon, 18) : ''}${text}</button>`;

  /* ---------- 見出しに出す「今の設定」 ---------- */
  const dot = (c: string | null | undefined) => (c ? `<i class="mn-dot" style="background:${esc(c)}"></i>` : '');
  const px = (l: Layer) => `${Math.round(l.w)}×${Math.round(l.h)}`;
  const seeThru = (l: Layer) => (l.opacity < 1 ? `透明度 ${Math.round(l.opacity * 100)}%` : '');
  const list = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join('・');

  /* ---------- 種類ごとの項目 ---------- */
  const head = (S: Layer[]) => {
    const one = S.length === 1 ? S[0] : null;
    const locked = S.every((l) => l.locked);
    const pair = S.every((l) => l.kind === 'photo' && l.pairId);
    const two = pair ? pairOf(ed.page, (S[0] as PhotoLayer).pairId) : null;
    return `<div class="mn-ph"><b>${one ? esc(one.kind === 'text' ? 'テキスト' : layerName(one)) : `${S.length} 個を選択中`}</b></div>
      <div class="mn-quick">${act('dup', 'copy', '複製', '複製')}${act('lock', locked ? 'lock' : 'unlock', locked ? 'ロックを外す' : 'ロックする', locked ? 'ロック中' : 'ロック')}${act('del', 'trash', '削除', '削除', locked)}</div>
      ${S.length && S.every((l) => canFlip(l) && !l.locked) ? `<div class="mn-chips">${act('flip', 'flip', '左右を反転する', '左右反転')}</div>` : ''}
      ${two ? `<div class="mn-row"><span>並び</span><div class="mn-seg" role="group" aria-label="前後の並び">${[false, true].map((c) => `<button class="${stacked(two) === c ? 'on' : ''}" aria-pressed="${stacked(two) === c}" data-a="lay:${c ? 'col' : 'row'}">${c ? '上下' : '左右'}</button>`).join('')}</div></div>` : ''}
      ${pair ? tgl('前後を一緒に直す', 'link', ed.link, '大きさ・位置・ぼかしなど。明るさ・色味は、切っていてもいつも同じ値です') : ''}`;
  };
  const alignUi = (S: Layer[]) => `
      <div class="mn-row"><span>${S.length === 1 ? 'ページに' : 'たがいに'}<br>そろえる</span><div class="mn-al">${[['alL', '左'], ['alC', '左右の中央'], ['alR', '右'], ['alT', '上'], ['alM', '上下の中央'], ['alB', '下']].map(([i, t]) => act(i, i, `${t}にそろえる`)).join('')}
      ${S.length > 2 ? act('disH', 'disH', '左右を等間隔に') + act('disV', 'disV', '上下を等間隔に') : ''}</div></div>`;
  const orderUi = () => `<p class="mn-sub">重なりの順番</p>
      <div class="mn-order">${act('front', 'front', '一番前へ', '一番前へ')}${act('up', 'up', '1 つ前へ', '1 つ前へ')}${act('back', 'toBack', '一番後ろへ', '一番後ろへ')}${act('down', 'down', '1 つ後ろへ', '1 つ後ろへ')}</div>`;
  const opacityUi = (l: Layer) => slider('透明度', 'opacity', l.opacity, 0, 100, 1, 100, '%');
  const boxUi = (l: Layer) => `<div class="mn-nums">${num('X', 'x', l.x)}${num('Y', 'y', l.y)}${num('幅', 'w', l.w)}${num('高さ', 'h', l.h)}${num(l.kind === 'photo' ? '枠の回転' : '回転', 'rot', l.rot)}</div>`;
  const nameUi = (l: Layer) => `<label class="mn-row"><span>名前</span><input type="text" data-f="name" value="${esc(l.name ?? '')}" placeholder="${esc(layerName({ ...l, name: undefined }))}"></label>`;
  const placeAll = (l: Layer) =>
    sec('place', 'move', '配置', 'そろえる・重なり・位置・透明度', list(px(l), seeThru(l)), alignUi([l]) + orderUi() + '<p class="mn-sub">位置と大きさ</p>' + boxUi(l) + opacityUi(l) + nameUi(l));
  /** 複数選んでいるとき */
  const many = (S: Layer[]) => {
    const grouped = S.every((l) => l.groupId && l.groupId === S[0].groupId);
    return sec('many', 'group', 'そろえる・まとめる', '並べ方・重なり・前後ペア', list(grouped && 'まとまり', seeThru(S[0])), `${alignUi(S)}
      <div class="mn-chips">${grouped ? act('ungroup', 'group', 'まとまりをばらす', 'ばらす') : act('group', 'group', 'まとめて 1 つのように動かす', 'まとめる')}${
        S.length === 2 && S.every((l) => l.kind === 'photo') && !(S[0] as PhotoLayer).pairId ? act('pair', 'link', '2 枚を術前・術後のペアにする', '前後ペアにする') : ''}</div>
      ${orderUi()}${opacityUi(S[0])}`, true);
  };

  const textUi = (l: TextLayer, n: number) => {
    const known = [...FONTS, ...MORE_FONTS];
    const lines = l.text.split('\n');
    const fontName = known.find((f) => f.css === l.font)?.label ?? l.font.split(',')[0].replace(/"/g, '');
    const fontSel = `<select data-f="font" aria-label="書体">${known.map((f) => `<option value="${esc(f.css)}" ${f.css === l.font ? 'selected' : ''}>${f.label}</option>`).join('')}
      ${!known.some((f) => f.css === l.font) && !localFonts.some((f) => `"${f}"` === l.font) ? `<option value="${esc(l.font)}" selected>${esc(fontName)}</option>` : ''}
      ${localFonts.length ? `<optgroup label="この端末の書体">${localFonts.map((f) => `<option value="${esc(`"${f}"`)}" ${`"${f}"` === l.font ? 'selected' : ''}>${esc(f)}</option>`).join('')}</optgroup>` : ''}</select>`;
    const many = n === 1 && lines.length > 1;
    return (
      sec('text', 'text', '文字', '内容・書体・大きさ・色', `${dot(l.color)}${esc(fontName)} ${Math.round(l.size)}`, `
      ${n === 1 ? `<textarea data-f="text" rows="${Math.min(6, Math.max(2, lines.length))}" aria-label="テキストの内容">${esc(l.text)}</textarea>` : ''}
      <div class="mn-row"><span>書体</span>${fontSel}</div>
      ${'queryLocalFonts' in window && !localFonts.length ? `<div class="mn-chips">${act('fonts', '', 'この Mac に入っている書体も選べるようにする', 'この Mac の書体も使う')}</div>` : ''}
      ${slider('大きさ', 'size', l.size, 10, 240)}
      ${seg('太さ', 'weight', l.weight, [[400, '細い'], [500, '普通'], [700, '太い'], [900, '極太']])}
      ${colors('色', 'color', l.color)}`, true) +
      sec('band', 'band', '帯・縁取り', `文字の後ろの帯・文字の線${many ? '・行ごとの大きさと色' : ''}`, list(l.band && `${dot(l.band.color)}帯${(l.band.opacity ?? 1) < 1 ? ` ${Math.round(l.band.opacity! * 100)}%` : ''}`, l.stroke && '縁取り', l.lineColors && Object.keys(l.lineColors).length > 0 && '行ごとの色', l.lineSizes && Object.keys(l.lineSizes).length > 0 && '行ごとの大きさ') || 'なし', `
      ${tgl('帯を付ける', 'band', !!l.band)}${l.band ? colors('帯の色', 'band.color', l.band.color) + slider('透明度', 'band.opacity', l.band.opacity ?? 1, 0, 100, 1, 100, '%') + '<p class="mn-sub">帯だけが透けます。文字は濃いままです</p>' + (n === 1 && ed.page.layers.some((o) => o.id !== l.id && o.kind === 'text' && o.band && !o.locked) ? `<div class="mn-chips">${act('bandAll', '', 'このページのほかの帯も、同じ透明度にする', 'ほかの帯も同じ透明度に')}</div>` : '') + slider('余白', 'band.padding', l.band.padding, 0, 120) + slider('角の丸み', 'band.radius', l.band.radius, 0, 120) : ''}
      ${tgl('縁取り（文字の線）', 'stroke', !!l.stroke)}${l.stroke ? colors('縁の色', 'stroke.color', l.stroke.color) + slider('縁の太さ', 'stroke.width', l.stroke.width, 1, 40) : ''}
      ${many ? `<p class="mn-sub">行ごとの大きさ（%）</p>${lines.map((t, i) => slider(esc(t.slice(0, 5) || `${i + 1} 行目`), `lineSizes.${i}`, Math.round((l.lineSizes?.[i] ?? 1) * 100), 40, 250)).join('')}
      <p class="mn-sub">行ごとの色</p>${lines.map((t, i) => colors(esc(t.slice(0, 5) || `${i + 1} 行目`), `lineColors.${i}`, l.lineColors?.[i] ?? null, '文字の色と同じ')).join('')}` : ''}`) +
      sec('text2', 'tc', '並べ方・間隔', '左右のそろえ・縦書き・行の頭', list(l.vertical ? '縦書き' : '横書き', { left: l.vertical ? '上' : '左', center: '中央', right: l.vertical ? '下' : '右', justify: '両端' }[l.align], { none: '', check: '✓', dot: '行頭に点' }[l.bullet]), `
      ${seg('そろえ', 'align', l.align, l.vertical
        ? [['left', '上'], ['center', '中央'], ['right', '下'], ['justify', '両端']]
        : [['left', ic('tl', 18), '左そろえ'], ['center', ic('tc', 18), '中央そろえ'], ['right', ic('tr', 18), '右そろえ'], ['justify', ic('tj', 18), '両端そろえ']])}
      ${seg('向き', 'vertical', l.vertical, [[false, '横書き'], [true, '縦書き']])}
      ${seg('行の頭', 'bullet', l.bullet, [['none', 'なし'], ['check', '✓'], ['dot', '・']])}
      ${slider('行の間隔', 'lineHeight', l.lineHeight, 0.8, 3, 0.05)}
      ${slider('文字の間隔', 'letterSpacing', l.letterSpacing, -10, 60)}`)
    );
  };

  /** 写真の枠がその形か（丸 = 正方形で角が半分まで丸い） */
  const frameIs = (l: PhotoLayer, k: string): boolean => {
    if (k === 'circle') return Math.abs(l.w - l.h) < 1 && l.radius >= l.w / 2 - 1;
    const [a, b] = k.split('/').map(Number);
    return Math.abs(l.w / l.h - a / b) < 0.01 && !frameIs(l, 'circle');
  };
  const FRAMES = [['4/5', '4:5'], ['1/1', '1:1'], ['3/4', '3:4'], ['9/16', '9:16'], ['16/9', '16:9'], ['circle', '丸']];

  /** 目元ぼかしの細かい調整。値はどれも、自動で見つけた目から見た大きさ・ずれ */
  const blurUi = (l: PhotoLayer, n: number) => {
    if (!l.shotId) return '<p class="mn-note">写真を入れると、ぼかしの大きさと位置を変えられます。</p>';
    const T = ed.tunes(l), auto = ed.hasAutoEyes(l);
    const put = `<div class="mn-chips">${act('eyes2', 'blur', '両目の位置にぼかしの楕円を置く', '両目に置く')}${act('eyes1', 'blur', '片目の位置にぼかしの楕円を置く（横顔など）', '片目に置く')}</div>`;
    if (!T.length) return `<p class="mn-warn">${ic('warn', 16)}この写真は目が見つからず、まだぼかしていません。隠したい所に手で置いてください。</p>${n === 1 ? put : ''}`;
    const t = tuneNow(l)!;
    const own = ed.ownBlur(l), at = ed.eyeOf(l);
    const far = auto && !own ? 200 : 800;
    // 2 つのときは画面での左右、3 つからは写真の上に出す番号で呼ぶ
    const E = blurEllipses(l, eyeBase(ed.ctx.photo(l.shotId)!));
    const L = E.length > 1 && E[0].cx > E[1].cx ? 1 : 0;
    const names: [number | null, string][] = T.length === 2 ? [[null, '両方一緒'], [L, '左'], [1 - L, '右']] : [[null, '全部一緒'], ...T.map((_, i): [number, string] => [i, String(i + 1)])];
    // 自動で見つけた目は、最後の 1 つを消せない（「目元をぼかす」を切る）
    const more = n === 1 ? `<div class="mn-chips">${act('eyeAdd', 'plus', 'ぼかしの楕円を 1 つ足す', 'ぼかしを足す', T.length >= BLUR_MAX)}${T.length > 1 || !auto ? act('eyeDel', 'trash', '選んでいるぼかしを消す', '選んだ分を消す', T.length > 1 && at === null) : ''}</div>` : '';
    return `
      ${n === 1 ? `<button class="mn-chip wide ${ed.blurring ? 'on' : ''}" data-a="blurOn" aria-pressed="${!!ed.blurring}">${ic(ed.blurring ? 'check' : 'move', 18)}${ed.blurring ? '写真の上で調整中' : '写真の上で動かす・大きさを変える'}</button>` : ''}
      ${more}
      ${T.length > 1 ? `<div class="mn-row"><span>直す所</span><div class="${T.length > 2 ? 'mn-chips' : 'mn-seg'}" role="group" aria-label="直すぼかし">${names.map(([v, t]) => `<button class="${T.length > 2 ? 'mn-chip s ' : ''}${at === v ? 'on' : ''}" aria-pressed="${at === v}" data-eye="${v ?? ''}">${t}</button>`).join('')}</div></div>` : ''}
      ${slider('横の大きさ', 'eye.w', t.w, EYE_MIN * 100, EYE_MAX * 100, 1, 100, '%')}
      ${slider('縦の大きさ', 'eye.h', t.h, EYE_MIN * 100, EYE_MAX * 100, 1, 100, '%')}
      ${slider('左右の位置', 'eye.dx', t.dx, -far, far, 1, 100)}
      ${slider('上下の位置', 'eye.dy', t.dy, -far, far, 1, 100)}
      ${slider('強さ', 'blurStrength', l.blurStrength ?? BLUR_STRENGTH, 1, 10)}
      <p class="mn-note">強さを上げると、ふちがなめらかに広がります。</p>${own && l.pairId && ed.link ? '<p class="mn-note">ぼかしを足す・消すと、位置と大きさはこの写真だけに効きます。</p>' : ''}
      <div class="mn-chips">${act('blur0', 'undo', auto ? 'ぼかしの位置と大きさを自動に戻す' : 'ぼかしの大きさを初めに戻す', auto ? (own ? '足した分も消して自動に戻す' : 'ぼかしを自動の位置に戻す') : 'ぼかしの大きさを戻す', !l.blurs && !l.blurScale)}</div>
      ${auto || n > 1 ? '' : `<p class="mn-sub">楕円を置き直す</p>${put}`}`;
  };

  const photoUi = (l: PhotoLayer, n: number) => {
    const shot = ed.shots.find((s) => s.id === l.shotId);
    const pair = !!l.pairId;
    const T = l.tone;
    const missing = l.blurEyes && l.shotId && !ed.tunes(l).length;
    return (
      sec('photo', 'photos', '写真の位置・大きさ', '入れ替え・動かす・傾き・寄り', l.shotId ? list(`${Math.round(l.adjust.zoom * 100)}%`, l.part && PART_LABEL[l.part]) : '写真なし', `
      ${n === 1 ? `<div class="mn-shot"><span class="mn-th" data-thumb="${esc(l.shotId ?? '')}"></span><div><b>${l.shotId ? esc(shot?.label ?? '写真') : 'まだ写真がありません'}</b>
        <div class="mn-chips">${act('shot', 'swap', '写真を選ぶ', l.shotId ? '入れ替え' : '写真を選ぶ')}</div></div></div>` : ''}
      ${n === 1 && l.shotId ? `<div class="mn-chips">${act('crop', 'move', '枠の中で写真を動かす・傾ける', '枠の中で動かす・傾ける')}${act('auto', 'wand', '手で動かした分を外して、自動の位置に戻す', '自動の位置に戻す')}</div>` : ''}
      ${slider('大きさ', 'adjust.zoom', l.adjust.zoom, 30, 400, 1, 100, '%')}
      ${slider('写真の傾き', 'adjust.rot', l.adjust.rot, -20, 20, 0.1, 1, '°')}
      <div class="mn-row"><span>寄り</span><select data-f="part" data-null aria-label="寄りの部位"><option value="">なし（顔全体）</option>${(Object.keys(PART_LABEL) as Part[]).map((p) => `<option value="${p}" ${l.part === p ? 'selected' : ''}>${PART_LABEL[p]}</option>`).join('')}</select></div>`, true) +
      sec('hide', 'blur', 'ぼかし', '目元を隠す', list(missing ? '<em>ぼかし未設定</em>' : `ぼかし${l.blurEyes ? 'オン' : 'オフ'}`), `
      ${tgl('目元をぼかす', 'blurEyes', l.blurEyes)}${l.blurEyes ? `<div class="mn-in">${blurUi(l, n)}</div>` : ''}`) +
      sec('label', 'text', '時期ラベル', 'BEFORE・AFTER など', l.label ? esc(l.label.text) : 'なし', `
        ${tgl('時期ラベルを付ける', 'label', !!l.label)}${l.label ? `
        ${n === 1 ? `<label class="mn-row"><span>文字</span><input type="text" data-f="label.text" value="${esc(l.label.text)}"></label><div class="mn-chips">${['BEFORE', 'AFTER', '術前', '術後', '術後1M'].map((t) => `<button class="mn-chip s" data-set="label.text" data-v='"${t}"'>${t}</button>`).join('')}</div>` : ''}
        ${seg('形', 'label.style', l.label.style, [['corner', '文字だけ'], ['band', '帯'], ['box', '箱入り']])}
        <div class="mn-row"><span>位置</span><div class="mn-pos">${(['tl', 'tc', 'tr', 'bl', 'bc', 'br'] as const).map((p) => `<button class="${l.label!.pos === p ? 'on' : ''}" data-set="label.pos" data-v='"${p}"' aria-label="${{ tl: '左上', tc: '上の中央', tr: '右上', bl: '左下', bc: '下の中央', br: '右下' }[p]}"></button>`).join('')}</div></div>
        ${slider('大きさ', 'label.size', l.label.size, 1.5, 10, 0.1, 1, '%')}${colors('文字の色', 'label.color', l.label.color)}${l.label.style !== 'corner' ? colors('帯の色', 'label.bandColor', l.label.bandColor ?? '#111111') : ''}
        ${n === 1 ? `<div class="mn-chips">${act('freeLabel', 'text', '時期ラベルを普通のテキストにして、自由に動かす', 'テキストとして切り離す')}</div>` : ''}` : ''}`) +
      sec('tone', 'sliders', '背景・色味', pair ? '黒さ・色合わせ・明るさ' : '黒さ・明るさ', list(l.blackBg > 0 && `黒 ${Math.round(l.blackBg)}%`, toneUsed(l) ? '<em>色味の調整あり</em>' : '調整なし'), `
      ${slider('背景の黒', 'blackBg', l.blackBg, 0, 100, 1, 1, '%')}
        ${pair ? slider('前後の色をそろえる', 'colorMatch', l.colorMatch, 0, 100, 1, 100, '%') : ''}
        <p class="mn-sub">明るさ・色味</p><p class="mn-note">初めは調整なしです。${pair ? '術前・術後には同じ値がかかります。' : ''}使った作品は、書き出す前に一度だけ確認が出ます。</p>
        ${slider('明るさ', 'tone.brightness', T.brightness, -100, 100)}${slider('コントラスト', 'tone.contrast', T.contrast, -100, 100)}${slider('彩度', 'tone.saturation', T.saturation, -100, 100)}${slider('色温度', 'tone.warmth', T.warmth, -100, 100)}
        <div class="mn-chips">${act('tone0', 'undo', '明るさ・色味を調整なしに戻す', '調整なしに戻す', !toneUsed(l))}</div>`) +
      sec('frame', 'frame', '枠', '形・角の丸み・線', list(FRAMES.find(([k]) => frameIs(l, k))?.[1] ?? '自由な形', l.border && '線あり'), `
        <div class="mn-row"><span>形</span><div class="mn-chips">${FRAMES
          .map(([k, t]) => `<button class="mn-chip s ${frameIs(l, k) ? 'on' : ''}" data-a="ar:${k}" aria-label="枠の形を${t}にする">${t}</button>`).join('')}</div></div>
        <p class="mn-note">四辺のつまみを動かすと、好きな縦横比にできます。</p>
        ${slider('角の丸み', 'radius', l.radius, 0, Math.ceil(Math.min(l.w, l.h) / 2))}${tgl('枠線を付ける', 'border', !!l.border)}${l.border ? colors('線の色', 'border.color', l.border.color) + slider('線の太さ', 'border.width', l.border.width, 1, 40) : ''}`)
    );
  };

  const penUi = (l: PenLayer) => {
    const mk = l.pen === 'marker';
    return (l.arch ? '<p class="mn-note">線の上の丸を動かすと、形が変わります。まん中の丸が頂点です。</p>' : '') +
      sec('pen', l.arch ? 'curve' : 'pen', l.arch ? '曲線' : 'ペン', l.arch ? '種類・色・太さ' : '種類・補正・色・太さ', `${dot(l.color)}${list(PEN_NAME[l.pen], `太さ ${Math.round(l.width)}`)}`, `
      ${seg('種類', 'pen', l.pen, (Object.keys(PEN_NAME) as PenKind[]).map((p) => [p, PEN_NAME[p]]))}
      ${l.arch ? '' : seg('補正', 'smooth', l.smooth, SMOOTH)}
      ${colors('色', 'color', l.color, '', PEN_COLORS)}
      ${slider('太さ', 'width', l.width, 1, maxWidth(l.pen))}
      ${mk ? seg('透け方', 'opacity', l.opacity, [[MARKER_SEE, '蛍光 40%'], [1, 'マーカー']]) : ''}`, true) +
      (mk ? '' : sec('penline', 'line', '線の形', '線種・両端の形', list(DASH.find(([k]) => k === l.dash)?.[2], (l.start !== 'none' || l.end !== 'none') && '端の形あり'), `
      ${seg('線種', 'dash', l.dash, DASH)}
      ${seg('始まり', 'start', l.start, END_L)}
      ${seg('終わり', 'end', l.end, END_R)}`));
  };

  const kindUi = (l: Layer, n: number): string => {
    if (l.kind === 'pen') return penUi(l);
    if (l.kind === 'text') return textUi(l, n);
    if (l.kind === 'photo') return photoUi(l, n);
    if (l.kind === 'shape') {
      const line = isLine(l) || l.shape === 'chevron';
      const ready = line ? '' : `${colors('塗り', 'fill', l.fill, '塗らない')}${tgl('線を付ける', 'stroke', !!l.stroke)}`;
      return sec('shape', 'shapes', '色・線', line ? '線の色と太さ' : '塗り・線・角の丸み', line ? `${dot(l.stroke?.color ?? '#111111')}太さ ${Math.round(l.stroke?.width ?? 6)}` : list(l.fill ? `${dot(l.fill)}塗り` : '塗りなし', l.stroke && `${dot(l.stroke.color)}線`), `${ready}${l.stroke || line ? colors('線の色', 'stroke.color', l.stroke?.color ?? '#111111') + slider('線の太さ', 'stroke.width', l.stroke?.width ?? 6, 1, 60) : ''}${l.shape === 'rect' ? slider('角の丸み', 'radius', l.radius, 0, 300) : ''}`, true);
    }
    if (l.kind === 'image')
      return sec('image', 'photos', '画像・枠線', '入れ替え・切り取り・線', list({ none: '切り取りなし', circle: '丸', rounded: '角丸', square: '四角' }[l.clip], l.border && '線あり'), `${n === 1 ? `<div class="mn-chips">${act('img', 'swap', '別の画像に入れ替える', '入れ替え')}</div>` : ''}
        ${seg('切り取り', 'clip', l.clip, [['none', 'なし'], ['circle', '丸'], ['rounded', '角丸'], ['square', '四角']])}
        ${l.clip === 'rounded' ? slider('角の丸み', 'radius', l.radius, 0, 300) : ''}
        ${tgl('枠線を付ける', 'border', !!l.border)}${l.border ? colors('線の色', 'border.color', l.border.color) + slider('線の太さ', 'border.width', l.border.width, 1, 60) : ''}`, true);
    const shape = LOGO_SHAPES.find((s) => s.id === l.logoId);
    const color = (l as LogoLayerEx).color ?? '#ffffff';
    return sec('logo', 'logo', 'ロゴの種類・色', '形を選ぶ・色を変える', `${shape?.tint === false ? '' : dot(color)}${shape?.label ?? ''}`, `<div class="mn-chips">${LOGO_SHAPES.map((s) => `<button class="mn-chip ${s.id === l.logoId ? 'on' : ''}" data-set="logoId" data-v='"${s.id}"'>${s.label}</button>`).join('')}</div>
      ${shape?.tint === false ? '' : colors('色', 'color', color)}`, true);
  };

  const pageUi = (p: Page) => `<div class="mn-ph"><b>ページ</b><small>何も選んでいないときの設定</small></div>
    ${sec('psize', 'page', 'ページの大きさ', '投稿先に合わせて選ぶ', SIZES.find((s) => s.w === p.w && s.h === p.h)?.label ?? `${p.w}×${p.h}`, `<div class="mn-sizes">${SIZES.map((s) => `<button class="${p.w === s.w && p.h === s.h ? 'on' : ''}" data-size="${s.w}x${s.h}"><i style="aspect-ratio:${s.w}/${s.h}"></i><b>${s.label}</b><small>${s.w}×${s.h}</small></button>`).join('')}</div>
      <div class="mn-nums">${num('幅', 'page.w', p.w)}${num('高さ', 'page.h', p.h)}</div>
      ${ed.doc.pages.length > 1 ? `<div class="mn-row"><span>変える範囲</span><div class="mn-seg"><button class="${pageScope === 'one' ? 'on' : ''}" data-scope="one">このページ</button><button class="${pageScope === 'all' ? 'on' : ''}" data-scope="all">全ページ</button></div></div>` : ''}
      ${tgl('中身も大きさに合わせる', 'pageFit', pageFit)}`, true)}
    ${sec('pbg', 'bg', '背景', '色を付ける・画像を敷く', p.bgImage ? '画像あり' : p.bg ? `${dot(p.bg)}色` : '透明', `${colors('色', 'page.bg', p.bg, '透明')}
      <div class="mn-chips">${act('bgImg', 'photos', '背景に画像を敷く', p.bgImage ? '画像を替える' : '画像を敷く')}${p.bgImage ? act('bgDel', 'trash', '背景の画像を外す', '外す') : ''}</div>
      ${p.bgImage ? seg('合わせ方', 'page.bgImage.fit', p.bgImage.fit, [['cover', 'いっぱいに'], ['contain', '全体を見せる']]) : ''}`)}
    ${sec('doc', 'type', '作品の名前', '保存するときの名前', esc(ed.doc.name) || '名前なし', `<label class="mn-row"><span>名前</span><input type="text" data-f="doc.name" value="${esc(ed.doc.name)}" placeholder="名前なし"></label>`)}`;

  /* ---------- 組み立て ---------- */
  let structure = '';
  let down = false;
  let timer = 0;
  /** 作り直すまで待つ時間。スイッチのつまみが動き終わるまでは作り直さない */
  let rest = 60;
  const build = () => {
    clearTimeout(timer);
    const S = ed.selected;
    const same = S.length > 0 && S.every((l) => l.kind === S[0].kind);
    scope = !S.length ? 'page' : `${S.length > 1 ? 'many-' : ''}${same ? S[0].kind : 'mix'}`;
    const one = S[0];
    const html = !S.length ? pageUi(ed.page)
      : S.length > 1 ? head(S) + many(S) + (same ? kindUi(one, S.length) : '')
      : head(S) + kindUi(one, 1) + placeAll(one);
    if (html === structure) return;
    const key = S.map((l) => l.id).join() || 'page';
    const keepScroll = el.dataset.for === key;
    const a = document.activeElement as HTMLInputElement | null;
    const f = a && el.contains(a) ? { f: a.dataset.f, type: a.type, s: a.selectionStart } : null;
    const top = el.scrollTop;
    el.innerHTML = structure = html;
    el.dataset.for = key;
    el.scrollTop = keepScroll ? top : 0;
    el.querySelectorAll<HTMLElement>('[data-thumb]').forEach((b) => {
      const s = ed.shots.find((x) => x.id === b.dataset.thumb);
      if (s) b.append(copyThumb(s.thumb));
    });
    if (f?.f && keepScroll) {
      const n = [...el.querySelectorAll<HTMLInputElement>(`[data-f="${f.f}"]`)].find((x) => x.type === f.type);
      n?.focus({ preventScroll: true });
      if (n && (n.type === 'text' || n.tagName === 'TEXTAREA')) n.setSelectionRange(f.s, f.s);
    }
  };
  /** 押している途中で作り直すとボタンが消えてしまうので、離してから作り直す */
  const buildSoon = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => ((rest = 60), down ? buildSoon() : build()), rest);
  };
  const obj = () => ({ ...(ed.selected[0] ?? {}), page: ed.page, doc: ed.doc, eye: tuneNow(ed.selected[0]) });
  /** 途中の変更は、欄を作り直さずに値だけ合わせる */
  const sync = () => {
    const o = obj();
    const ae = document.activeElement;
    el.querySelectorAll<HTMLInputElement>('[data-f]').forEach((i) => {
      if (i === ae || i.type === 'color') return;
      const v = get(o, i.dataset.f!);
      if (v == null) return;
      const k = i.dataset.k ? Number(i.dataset.k) : 0;
      const s = k ? (i.type === 'number' ? fmt(Number(v) * k) : String(Number(v) * k)) : String(v);
      if (i.type === 'range') setDial(i, s);
      else if (i.value !== s) i.value = s;
    });
    structure = ''; // 値が変わったので、次は必ず作り直す
  };
  el.addEventListener('pointerdown', () => (down = true));
  const release = () => (down = false);
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  /* ---------- 値を入れる ---------- */
  const resize = (w: number, h: number) => {
    w = Math.round(Math.min(6000, Math.max(64, w)));
    h = Math.round(Math.min(6000, Math.max(64, h)));
    ed.setDoc({ ...ed.doc, pages: ed.doc.pages.map((p, i) => (pageScope === 'all' || i === ed.pi ? resizePage(p, w, h, pageFit) : p)) });
  };
  const setLayer = (l: Layer, f: string, v: unknown): Layer => {
    if (f === 'w' || f === 'h') {
      const n = Math.max(4, Number(v));
      // 形を変えてはいけないもの（ロゴ・切り取らない画像）は、縦横比のまま
      const keep = l.kind === 'logo' || (l.kind === 'image' && (l.clip === 'none' || l.clip === 'circle'));
      const r = keep ? (f === 'w' ? l.h / l.w : l.w / l.h) : 0;
      const q = setEdge(l, f === 'w' ? 'r' : 'b', n);
      const z = keep ? setEdge(q, f === 'w' ? 'b' : 'r', n * r) : q;
      return z.kind === 'text' ? fitText(z) : z;
    }
    if (f === 'rot') return rotateAbout(l, normDeg(Number(v) - l.rot), l.x + l.w / 2, l.y + l.h / 2);
    if (f === 'pen' && l.kind === 'pen' && v !== l.pen) {
      // 蛍光ペンにしたら透かす。やめたら、蛍光ペンの初めの透け方のときだけ元に戻す
      return { ...l, pen: v as PenKind, opacity: v === 'marker' && l.opacity === 1 ? MARKER_SEE : l.pen === 'marker' && l.opacity === MARKER_SEE ? 1 : l.opacity };
    }
    if (f === 'name') return { ...l, name: String(v) || undefined };
    if (f.startsWith('lineColors.') && l.kind === 'text') {
      const c = { ...l.lineColors };
      const i = Number(f.split('.')[1]);
      if (v == null) delete c[i];
      else c[i] = String(v);
      return { ...l, lineColors: c };
    }
    if (f.startsWith('lineSizes.') && l.kind === 'text') {
      const c = { ...l.lineSizes };
      const i = Number(f.split('.')[1]);
      if (Number(v) === 100) delete c[i];
      else c[i] = Number(v) / 100;
      return fitText({ ...l, lineSizes: c });
    }
    if (f === 'vertical' && l.kind === 'text' && v !== l.vertical) {
      // 向きを変えたら、箱の縦と横を入れ替える
      const n = { ...l, vertical: !!v, w: l.h, h: l.w };
      return fitText({ ...n, h: n.vertical ? Math.min(n.h, ed.page.h * 0.8) : n.h });
    }
    if (f === 'clip' && l.kind === 'image') {
      const n = { ...l, clip: v as typeof l.clip };
      if (v === 'circle') {
        const s = Math.min(l.w, l.h);
        return { ...n, w: s, h: s, x: l.x + (l.w - s) / 2, y: l.y + (l.h - s) / 2 };
      }
      if (v === 'none') return natural(n);
      return n;
    }
    if (f.startsWith('stroke.') && l.kind === 'shape' && !l.stroke) l = { ...l, stroke: { width: 6, color: '#111111' } };
    const n = put(l, f, v);
    return n.kind === 'text' && !/^(color|lineColors|band\.(color|radius|opacity)|stroke|opacity|[xy]$)/.test(f) ? fitText(n) : n;
  };
  /** 切り取らない画像は、元の縦横比に戻す */
  const natural = (l: Extract<Layer, { kind: 'image' }>) => {
    const i = ed.ctx.image(l.src);
    if (!i) return l;
    const ar = ('naturalWidth' in i ? i.naturalWidth : i.width) / ('naturalHeight' in i ? i.naturalHeight : i.height) || 1;
    const w = Math.min(l.w, l.h * ar), h = w / ar;
    return { ...l, w, h, x: l.x + (l.w - w) / 2, y: l.y + (l.h - h) / 2 };
  };
  /** 選んでいる写真。ペアの両方を選んでいるときに 2 回かからないよう、片方ずつに絞る */
  const photoIds = () => {
    const seen = new Set<string>();
    return ed.selected.filter((l) => {
      const k = l.kind === 'photo' && l.pairId;
      if (!k || !ed.link) return l.kind === 'photo';
      return seen.has(k) ? false : !!seen.add(k);
    }).map((l) => l.id);
  };
  /** 目元ぼかしの楕円。両目一緒のとき、大きさは同じ値に、位置は同じだけ動かす */
  const applyEye = (k: keyof EyeTune, v: number, live: boolean) =>
    ed.editPhoto(photoIds(), (l) => {
      const now = tuneNow(l);
      return now ? ed.withTunes(l, ed.tunes(l).map((t, i) => (i !== (ed.eyeOf(l) ?? i) ? t : { ...t, [k]: k === 'w' || k === 'h' ? v : t[k] + v - now[k] }))) : l;
    }, live);
  /** 手で楕円を置く所（写真の座標）。今見えている所の真ん中の少し上 */
  const spot = (l: PhotoLayer) => {
    const src = l.shotId ? ed.ctx.photo(l.shotId) : undefined;
    const M = photoMatrix(l, ed.page, ed.ctx, { pages: ed.doc.pages });
    if (!src || !M) return null;
    const s = scaleOf(M) ** 2;
    const X = l.w / 2 - M[4], Y = l.h * 0.4 - M[5];
    return { a: eyeBase(src), cx: (M[0] * X + M[1] * Y) / s, cy: (M[2] * X + M[3] * Y) / s };
  };
  /** 楕円を足す（i がなければ）・i 番目を消す。この写真だけに効く */
  const changeEyes = (l: PhotoLayer, i?: number) => {
    const p = spot(l);
    if (!p) return;
    let E = blurEllipses(l, p.a);
    if (i !== undefined) E = E.filter((_, j) => j !== i);
    else {
      // 大きさは今あるものに合わせ、重なって見失わないように空いた所へ置く
      const { rx, ry } = E[E.length - 1] ?? eyeRef(p.a, 0);
      let { cx, cy } = p;
      while (E.some((e) => Math.hypot(e.cx - cx, e.cy - cy) < rx * 1.8)) cy += rx * 0.5;
      E = [...E, { cx, cy, rx, ry }];
    }
    // 1 つだけ選んでおく（全部一緒のままだと、次に動かしたとき、ほかのぼかしまでずれる）
    ed.eye = E.length > 1 ? E.length - 1 : null;
    ed.blur = E.length ? l.id : null;
    ed.crop = null;
    ed.edit((q) => mapLayers(q, new Set([l.id]), (x) => setEllipses(x as PhotoLayer, p.a, E)));
  };
  /** 目が見つからない写真に、両目または片目の楕円を置く */
  const placeEyes = (l: PhotoLayer, n: number) => {
    const p = spot(l);
    if (!p) return;
    const { a, cx, cy } = p;
    const gap = n > 1 ? (eyeRef(a, 1).cx - eyeRef(a, 0).cx) / 2 : 0;
    ed.eye = null;
    ed.blur = l.id;
    ed.editPhoto([l.id], (q) => ed.withTunes({ ...q, blurs: undefined }, Array.from({ length: n }, (_, i) => {
      const r = eyeRef(a, i);
      const z = q.blurScale?.[i] ?? q.blurScale?.[0] ?? { w: 1, h: 1 };
      return { ...z, dx: (cx + (i ? gap : -gap) - r.cx) / r.rx, dy: (cy - r.cy) / r.rx };
    })));
  };
  const apply = (f: string, v: unknown, live: boolean) => {
    if (f.startsWith('page.')) ed.edit((p) => put(p, f.slice(5), v), live);
    else if (f === 'doc.name') ed.setDoc({ ...ed.doc, name: String(v) }, live);
    else if (f.startsWith('eye.')) applyEye(f.slice(4) as keyof EyeTune, Number(v), live);
    else if (ed.selected[0]?.kind === 'photo' && ed.selected.every((l) => l.kind === 'photo') && /^(adjust|label|radius|border|tone|colorMatch|blackBg|blur|part)/.test(f)) {
      ed.editPhoto(photoIds(), (l) => put(l, f, v), live);
    } else ed.editSel((l) => setLayer(l, f, v), live);
  };
  const valueOf = (i: HTMLInputElement): unknown => {
    if (i.dataset.k) {
      if (i.value === '' || Number.isNaN(Number(i.value))) return undefined;
      let n = Number(i.value);
      const r = i.type === 'number' ? el.querySelector<HTMLInputElement>(`input[type="range"][data-f="${i.dataset.f}"]`) : null;
      if (r) n = Math.min(i.dataset.f === 'size' ? 2000 : Number(r.max), Math.max(Number(r.min), n));
      return n / Number(i.dataset.k);
    }
    return 'null' in i.dataset ? i.value || null : i.value;
  };
  el.addEventListener('input', (e) => {
    const i = e.target as HTMLInputElement;
    const f = i.dataset.f;
    // 数字を打っている途中・ページの大きさ・選ぶ欄は、打ち終わってから
    if (!f || i.type === 'number' || i.tagName === 'SELECT') return;
    const v = valueOf(i);
    if (v !== undefined) apply(f, v, true);
  });
  el.addEventListener('change', (e) => {
    const i = e.target as HTMLInputElement;
    const f = i.dataset.f;
    if (!f) return;
    const v = valueOf(i);
    if (v === undefined) return sync();
    if (f === 'page.w') return resize(Number(v), ed.page.h);
    if (f === 'page.h') return resize(ed.page.w, Number(v));
    apply(f, v, false);
  });
  el.addEventListener('keydown', (e) => {
    const i = e.target as HTMLInputElement;
    if (e.key === 'Enter' && i.tagName === 'INPUT' && !e.isComposing) i.blur();
  });

  const toggle = (k: string, on: boolean) => {
    if (k === 'link') {
      ed.link = on;
      return ed.emit('view');
    }
    if (k === 'pageFit') return void (pageFit = on);
    if (k === 'blurEyes') {
      // 付けたらすぐ、写真の上で大きさと位置を直せるようにする
      ed.blur = on && ed.sel.size === 1 ? ed.selected[0].id : null;
      return apply('blurEyes', on, false);
    }
    const S = ed.selected[0];
    const short = Math.min(ed.page.w, ed.page.h);
    // 帯と縁取りは、文字の色と反対の明るさにする（同じ色だと読めない）
    const contrast = S?.kind === 'text' && !isLight(S.color) ? '#ffffff' : '#111111';
    const def: Record<string, unknown> = {
      band: { color: contrast, padding: Math.round(S?.kind === 'text' ? S.size * 0.35 : 20), radius: 0 },
      stroke: S?.kind === 'text' ? { width: Math.max(2, Math.round(S.size * 0.06)), color: contrast } : { width: 6, color: '#111111' },
      border: { width: Math.round(short * 0.006), color: '#ffffff' },
      label: { text: S?.kind === 'photo' && S.role === 'after' ? 'AFTER' : 'BEFORE', style: 'corner', pos: 'bl', size: 3.4, color: '#ffffff', bandColor: '#111111' },
    };
    apply(k, on ? def[k] : null, false);
  };

  const align = (a: string) => {
    const S = ed.selected.filter((l) => !l.locked);
    if (!S.length) return;
    const B = S.length === 1 ? { x: 0, y: 0, w: ed.page.w, h: ed.page.h } : union(S.map(aabb));
    if (a === 'disH' || a === 'disV') {
      const hz = a === 'disH';
      const items = S.map((l) => ({ l, b: aabb(l) })).sort((p, q) => (hz ? p.b.x - q.b.x : p.b.y - q.b.y));
      const sum = items.reduce((t, i) => t + (hz ? i.b.w : i.b.h), 0);
      const gap = ((hz ? B.w : B.h) - sum) / (items.length - 1);
      let at = hz ? B.x : B.y;
      const d = new Map<string, number>();
      for (const i of items) {
        d.set(i.l.id, at - (hz ? i.b.x : i.b.y));
        at += (hz ? i.b.w : i.b.h) + gap;
      }
      return ed.edit((p) => mapLayers(p, new Set(d.keys()), (l) => moveBy(l, hz ? d.get(l.id)! : 0, hz ? 0 : d.get(l.id)!)));
    }
    ed.edit((p) => mapLayers(p, new Set(S.map((l) => l.id)), (l) => {
      const b = aabb(l);
      const dx = a === 'alL' ? B.x - b.x : a === 'alC' ? B.x + B.w / 2 - b.x - b.w / 2 : a === 'alR' ? B.x + B.w - b.x - b.w : 0;
      const dy = a === 'alT' ? B.y - b.y : a === 'alM' ? B.y + B.h / 2 - b.y - b.h / 2 : a === 'alB' ? B.y + B.h - b.y - b.h : 0;
      return moveBy(l, dx, dy);
    }));
  };
  const freeLabel = (l: PhotoLayer) => {
    const b = l.label;
    if (!b) return;
    const size = (Math.min(ed.page.w, ed.page.h) * b.size) / 100;
    const pad = b.style === 'corner' ? 0 : Math.round(size * 0.35);
    const w = b.style === 'band' ? l.w : Math.min(l.w, [...b.text].length * size * 0.85 + pad * 2 + size * 0.4);
    const t = fitText(newLayer('text', {
      text: b.text, size, color: b.color, weight: 700, font: FONTS[1].css, lineHeight: 1.2, w, h: size * 1.2 + pad * 2,
      align: b.style === 'corner' ? (b.pos[1] === 'r' ? 'right' : b.pos[1] === 'c' ? 'center' : 'left') : 'center',
      band: b.style === 'corner' ? null : { color: b.bandColor ?? '#111111', padding: pad, radius: 0 },
    }) as TextLayer);
    const m = b.style === 'band' ? 0 : size * 0.6;
    t.x = b.pos[1] === 'l' ? l.x + m : b.pos[1] === 'r' ? l.x + l.w - m - t.w : l.x + (l.w - t.w) / 2;
    t.y = b.pos[0] === 't' ? l.y + m : l.y + l.h - m - t.h;
    ed.sel = new Set([t.id]);
    ed.edit((p) => ({ ...p, layers: p.layers.flatMap((q) => (q.id === l.id ? [{ ...l, label: null }, t] : [q])) }));
  };

  el.addEventListener('click', (e) => {
    const box = (e.target as Element).closest('summary')?.parentElement as HTMLDetailsElement | undefined;
    if (box) {
      const open = !box.open;
      // 1 つ開いたら、ほかは閉じる。押した見出しは、同じ高さに残す
      if (open) {
        const top = box.getBoundingClientRect().top;
        el.querySelectorAll<HTMLDetailsElement>('.mn-cat').forEach((d) => {
          if (d === box) return;
          d.open = false;
          opened[`${scope}:${d.dataset.sec}`] = false;
        });
        el.scrollTop += box.getBoundingClientRect().top - top;
        // 開いた中身が下に隠れるときは、見える所まで送る（見出しは隠さない）
        requestAnimationFrame(() => {
          const b = box.getBoundingClientRect(), v = el.getBoundingClientRect();
          if (b.bottom > v.bottom) el.scrollTop += Math.min(b.bottom - v.bottom, b.top - v.top);
        });
      }
      opened[`${scope}:${box.dataset.sec}`] = open;
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(opened));
      } catch {
        /* 覚えられなくても動く */
      }
      const hide = box.dataset.sec === 'hide';
      if (hide || (open && ed.blur)) {
        const l = ed.selected[0];
        ed.blur = hide && open && ed.sel.size === 1 && l?.kind === 'photo' && l.blurEyes ? l.id : null;
        rest = 220;
        ed.emit('view');
      }
      return;
    }
    const b = (e.target as Element).closest<HTMLElement>('button');
    if (!b) return;
    const d = b.dataset;
    if (d.eye !== undefined) {
      ed.eye = d.eye === '' ? null : Number(d.eye);
      return ed.emit('view');
    }
    if (d.t) {
      const on = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', String(on));
      rest = 220;
      return toggle(d.t, on);
    }
    if (d.set) return apply(d.set, JSON.parse(d.v!), false);
    if (d.size) {
      const [w, h] = d.size.split('x').map(Number);
      return resize(w, h);
    }
    if (d.scope) {
      pageScope = d.scope as 'one' | 'all';
      structure = '';
      return build();
    }
    const S = ed.selected;
    const one = S[0];
    if (d.a?.startsWith('ar:')) {
      // 写真の枠の形を変える（幅はそのまま、まん中を動かさない）。丸は正方形にして角を半分まで丸める
      const k = d.a.slice(3);
      const r = k === 'circle' ? 1 : Number(k.split('/')[0]) / Number(k.split('/')[1]);
      return ed.editSel((l) => {
        if (l.kind !== 'photo') return l;
        const w = k === 'circle' ? Math.min(l.w, l.h) : l.w, hh = w / r;
        return { ...l, w, h: hh, x: l.x + (l.w - w) / 2, y: l.y + (l.h - hh) / 2, radius: k === 'circle' ? w / 2 : l.radius >= Math.min(l.w, l.h) / 2 - 1 ? 0 : l.radius };
      });
    }
    if (d.a?.startsWith('lay:')) {
      const ids = new Set(S.flatMap((l) => (l.kind === 'photo' && l.pairId ? [l.pairId] : [])));
      return ed.edit((p) => [...ids].reduce((q, k) => layPair(q, k, d.a === 'lay:col'), p));
    }
    switch (d.a) {
      case 'flip': {
        const b = union(S.map(aabb));
        return ed.edit((p) => mapLayers(p, ed.sel, (l) => flipAbout(l, b.x + b.w / 2)));
      }
      case 'bandAll': {
        const o = one?.kind === 'text' ? one.band?.opacity ?? 1 : 1;
        ed.edit((p) => ({ ...p, layers: p.layers.map((l) => (l.kind === 'text' && l.band && !l.locked ? { ...l, band: { ...l.band, opacity: o } } : l)) }));
        return hook.toast(`このページの帯を ${Math.round(o * 100)}% にそろえました`);
      }
      case 'dup': return hook.duplicate();
      case 'del': return hook.remove();
      case 'front': case 'back': case 'up': case 'down':
        return ed.edit((p) => reorder(p, ed.sel, d.a as Order));
      case 'lock': {
        const on = !S.every((l) => l.locked);
        return ed.editSel((l) => ({ ...l, locked: on }));
      }
      case 'group': return ed.edit((p) => group(p, ed.sel));
      case 'ungroup': return ed.edit((p) => ungroup(p, ed.sel));
      case 'pair': {
        const [a, c] = ([...S] as PhotoLayer[]).sort((p, q) => p.x + p.y - q.x - q.y);
        const k = uid();
        return ed.edit((p) => mapLayers(p, ed.sel, (l) => ({ ...(l as PhotoLayer), pairId: k, role: l.id === a.id ? 'before' : 'after', tone: a.tone, colorMatch: c.colorMatch || a.colorMatch })));
      }
      case 'shot': return hook.pickPhoto(one.id);
      case 'crop':
        ed.blur = null;
        ed.crop = one.id;
        return ed.emit('view');
      case 'auto': return apply('adjust', { zoom: 1, dx: 0, dy: 0, rot: 0 }, false);
      case 'blurOn':
        ed.blur = ed.blurring ? null : one.id;
        ed.crop = null;
        return ed.emit('view');
      case 'blur0': return ed.resetBlur(photoIds());
      case 'eyeAdd': return changeEyes(one as PhotoLayer);
      case 'eyeDel': return changeEyes(one as PhotoLayer, ed.eyeOf(one as PhotoLayer) ?? 0);
      case 'eyes1': case 'eyes2': return placeEyes(one as PhotoLayer, d.a === 'eyes2' ? 2 : 1);
      case 'tone0': return apply('tone', { ...NO_TONE }, false);
      case 'freeLabel': return freeLabel(one as PhotoLayer);
      case 'img': return hook.pickImage(false, one.id);
      case 'bgImg': return hook.pickImage(true);
      case 'bgDel': return ed.edit((p) => ({ ...p, bgImage: null }));
      case 'fonts':
        (window as unknown as { queryLocalFonts(): Promise<{ family: string }[]> })
          .queryLocalFonts()
          .then((a) => {
            localFonts = [...new Set(a.map((x) => x.family))];
            structure = '';
            build();
            if (!localFonts.length) hook.toast('この端末の書体を読めませんでした');
          })
          .catch(() => hook.toast('この端末の書体を読めませんでした'));
        return;
      default:
        if (d.a) align(d.a);
    }
  });

  ed.on((c) => (c === 'live' ? sync() : c === 'sel' ? (structure = '', build()) : (structure = '', buildSoon())));
  build();
  return {
    destroy: () => {
      clearTimeout(timer);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    },
  };
}

export function copyThumb(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}
