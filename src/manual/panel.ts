/** 右の設定欄。選んだレイヤーの種類ごとの項目だけを出す。何も選んでいなければページの設定 */
import { NO_TONE } from '../doc/types';
import type { Layer, LogoLayer, Page, PhotoLayer, TextLayer } from '../doc/types';
import { COLORS, FONTS, LOGO_SHAPES } from '../finish';
import { PART_LABEL } from '../render';
import type { Part } from '../render';
import { esc, ic } from './dom';
import { aabb, fitText, group, isLight, isLine, mapLayers, moveBy, normDeg, reorder, resizePage, rotateAbout, setEdge, toneUsed, uid, ungroup, union } from './ops';
import type { Order } from './ops';
import type { Ed } from './state';
import { newLayer } from './deps';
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
const SHAPE_NAME = { rect: '四角', ellipse: '丸', line: '線', arrow: '矢印', chevron: '›' } as const;
export function layerName(l: Layer): string {
  if (l.name) return l.name;
  if (l.kind === 'text') return l.text.trim().split('\n')[0].slice(0, 20) || 'テキスト';
  if (l.kind === 'photo') return `症例写真${l.role === 'before' ? '：術前' : l.role === 'after' ? '：術後' : ''}`;
  if (l.kind === 'shape') return `図形：${SHAPE_NAME[l.shape]}`;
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

export function makePanel(ed: Ed, el: HTMLElement, hook: PanelHooks) {
  const opened = new Map<string, boolean>();
  let pageScope: 'one' | 'all' = 'all';
  let pageFit = true;
  let localFonts: string[] = [];

  /* ---------- 部品 ---------- */
  const sec = (key: string, title: string, body: string, open = true) =>
    `<details class="mn-sec" data-sec="${key}" ${opened.get(key) ?? open ? 'open' : ''}><summary>${title}${ic('chev', 14)}</summary><div class="mn-sec-b">${body}</div></details>`;
  /** k = 表示する値 ÷ 中の値（% で見せるときは 100） */
  const slider = (label: string, f: string, v: number, min: number, max: number, step = 1, k = 1, unit = '') =>
    `<div class="mn-row sl"><span>${label}</span><input type="range" data-f="${f}" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${v * k}" aria-label="${label}">
     <label class="mn-num"><input type="number" inputmode="decimal" data-f="${f}" data-k="${k}" step="${step}" value="${fmt(v * k)}" aria-label="${label}の数値">${unit ? `<small>${unit}</small>` : ''}</label></div>`;
  const num = (label: string, f: string, v: number) =>
    `<label class="mn-num lab"><small>${label}</small><input type="number" inputmode="decimal" data-f="${f}" data-k="1" value="${fmt(v)}" aria-label="${label}"></label>`;
  const fmt = (v: number) => String(Math.round(v * 10) / 10);
  const colors = (label: string, f: string, v: string | null | undefined, none = '') => {
    const cur = (v ?? '').toLowerCase();
    const has = COLORS.includes(cur);
    const hex = /^#[0-9a-f]{6}$/.test(cur) ? cur : '#ffffff';
    return `<div class="mn-row col"><span>${label}</span><div class="mn-sws" role="group" aria-label="${label}">${none ? `<button class="mn-sw none ${v == null ? 'on' : ''}" data-set="${f}" data-v="null" aria-label="${none}" title="${none}"></button>` : ''}
      ${COLORS.map((c) => `<button class="mn-sw ${cur === c ? 'on' : ''}" style="background:${c}" data-set="${f}" data-v='"${c}"' aria-label="色 ${c}"></button>`).join('')}
      <label class="mn-sw pick ${v && !has ? 'on' : ''}" style="${v && !has ? `background:${esc(v)}` : ''}" title="ほかの色">${v && !has ? '' : ic('plus', 14)}<input type="color" data-f="${f}" value="${hex}" aria-label="${label}：ほかの色"></label></div></div>`;
  };
  const seg = (label: string, f: string, v: Val | undefined, opts: [Val, string, string?][]) =>
    `<div class="mn-row"><span>${label}</span><div class="mn-seg" role="group" aria-label="${label}">${opts
      .map(([x, t, tip]) => `<button class="${x === v ? 'on' : ''}" aria-pressed="${x === v}" data-set="${f}" data-v='${esc(JSON.stringify(x))}' ${tip ? `aria-label="${tip}" title="${tip}"` : ''}>${t}</button>`)
      .join('')}</div></div>`;
  const tgl = (label: string, key: string, on: boolean, note = '') =>
    `<label class="mn-tgl"><span>${label}${note ? `<small>${note}</small>` : ''}</span>${switchHtml(`mn-t-${key}`, on, label).replace('<button', `<button data-t="${key}"`)}</label>`;
  const act = (a: string, icon: string, label: string, text = '', off = false) =>
    `<button class="${text ? 'mn-chip' : 'mn-ib sm'}" data-a="${a}" aria-label="${label}" title="${label}" ${off ? 'disabled' : ''}>${icon ? ic(icon, 18) : ''}${text}</button>`;

  /* ---------- 種類ごとの項目 ---------- */
  const head = (S: Layer[]) => {
    const one = S.length === 1 ? S[0] : null;
    const locked = S.every((l) => l.locked);
    const grouped = S.length > 1 && S.every((l) => l.groupId && l.groupId === S[0].groupId);
    return `<div class="mn-ph"><b>${one ? esc(one.kind === 'text' ? 'テキスト' : layerName(one)) : `${S.length} 個を選択中`}</b></div>
      <div class="mn-acts">${act('dup', 'copy', '複製')}${act('front', 'front', '一番前へ')}${act('up', 'up', '1 つ前へ')}${act('down', 'down', '1 つ後ろへ')}${act('back', 'toBack', '一番後ろへ')}
      ${act('lock', locked ? 'lock' : 'unlock', locked ? 'ロックを外す' : 'ロックする')}${act('del', 'trash', '削除', '', locked)}</div>
      ${S.length > 1 ? `<div class="mn-chips">${grouped ? act('ungroup', 'group', 'まとまりをばらす', 'ばらす') : act('group', 'group', 'まとめて 1 つのように動かす', 'まとめる')}${
        S.length === 2 && S.every((l) => l.kind === 'photo') && !(S[0] as PhotoLayer).pairId ? act('pair', 'link', '2 枚を術前・術後のペアにする', '前後ペアにする') : ''}</div>` : ''}`;
  };
  const place = (S: Layer[]) => {
    const l = S[0];
    const one = S.length === 1;
    return sec('place', '配置', `
      <div class="mn-row"><span>${one ? 'ページに' : 'たがいに'}<br>そろえる</span><div class="mn-al">${[['alL', '左'], ['alC', '左右の中央'], ['alR', '右'], ['alT', '上'], ['alM', '上下の中央'], ['alB', '下']].map(([i, t]) => act(i, i, `${t}にそろえる`)).join('')}
      ${S.length > 2 ? act('disH', 'disH', '左右を等間隔に') + act('disV', 'disV', '上下を等間隔に') : ''}</div></div>
      ${one ? `<div class="mn-nums">${num('X', 'x', l.x)}${num('Y', 'y', l.y)}${num('幅', 'w', l.w)}${num('高さ', 'h', l.h)}${num('回転', 'rot', l.rot)}</div>` : ''}
      ${slider('透明度', 'opacity', l.opacity, 0, 100, 1, 100, '%')}
      ${one ? `<label class="mn-row"><span>名前</span><input type="text" data-f="name" value="${esc(l.name ?? '')}" placeholder="${esc(layerName({ ...l, name: undefined }))}"></label>` : ''}`, false);
  };

  const textUi = (l: TextLayer, n: number) => {
    const known = [...FONTS, ...MORE_FONTS];
    const lines = l.text.split('\n');
    const fontSel = `<select data-f="font" aria-label="書体">${known.map((f) => `<option value="${esc(f.css)}" ${f.css === l.font ? 'selected' : ''}>${f.label}</option>`).join('')}
      ${!known.some((f) => f.css === l.font) && !localFonts.some((f) => `"${f}"` === l.font) ? `<option value="${esc(l.font)}" selected>${esc(l.font.split(',')[0].replace(/"/g, ''))}</option>` : ''}
      ${localFonts.length ? `<optgroup label="この端末の書体">${localFonts.map((f) => `<option value="${esc(`"${f}"`)}" ${`"${f}"` === l.font ? 'selected' : ''}>${esc(f)}</option>`).join('')}</optgroup>` : ''}</select>`;
    return (
      sec('text', 'テキスト', `
      ${n === 1 ? `<textarea data-f="text" rows="${Math.min(6, Math.max(2, lines.length))}" aria-label="テキストの内容">${esc(l.text)}</textarea>` : ''}
      <div class="mn-row"><span>書体</span>${fontSel}</div>
      ${'queryLocalFonts' in window && !localFonts.length ? `<div class="mn-chips">${act('fonts', '', 'この Mac に入っている書体も選べるようにする', 'この Mac の書体も使う')}</div>` : ''}
      ${slider('大きさ', 'size', l.size, 10, 240)}
      ${seg('太さ', 'weight', l.weight, [[400, '細い'], [500, '普通'], [700, '太い'], [900, '極太']])}
      ${colors('色', 'color', l.color)}
      ${seg('そろえ', 'align', l.align, l.vertical
        ? [['left', '上'], ['center', '中央'], ['right', '下'], ['justify', '両端']]
        : [['left', ic('tl', 18), '左そろえ'], ['center', ic('tc', 18), '中央そろえ'], ['right', ic('tr', 18), '右そろえ'], ['justify', ic('tj', 18), '両端そろえ']])}
      ${seg('向き', 'vertical', l.vertical, [[false, '横書き'], [true, '縦書き']])}
      ${seg('行の頭', 'bullet', l.bullet, [['none', 'なし'], ['check', '✓'], ['dot', '・']])}
      ${tgl('縁取り（文字の線）', 'stroke', !!l.stroke)}${l.stroke ? colors('縁の色', 'stroke.color', l.stroke.color) + slider('縁の太さ', 'stroke.width', l.stroke.width, 1, 40) : ''}`) +
      sec('band', '後ろの帯', `${tgl('帯を付ける', 'band', !!l.band)}${l.band ? colors('帯の色', 'band.color', l.band.color) + slider('余白', 'band.padding', l.band.padding, 0, 120) + slider('角の丸み', 'band.radius', l.band.radius, 0, 120) : ''}`, !!l.band) +
      sec('text2', '詳しく', `
        ${slider('行の間隔', 'lineHeight', l.lineHeight, 0.8, 3, 0.05)}
        ${slider('文字の間隔', 'letterSpacing', l.letterSpacing, -10, 60)}
        ${n === 1 && lines.length > 1 ? `<p class="mn-sub">行ごとの色</p>${lines.map((t, i) => colors(esc(t.slice(0, 5) || `${i + 1} 行目`), `lineColors.${i}`, l.lineColors?.[i] ?? null, '文字の色と同じ')).join('')}` : ''}`, false)
    );
  };

  /** 写真の枠がその形か（丸 = 正方形で角が半分まで丸い） */
  const frameIs = (l: PhotoLayer, k: string): boolean => {
    if (k === 'circle') return Math.abs(l.w - l.h) < 1 && l.radius >= l.w / 2 - 1;
    const [a, b] = k.split('/').map(Number);
    return Math.abs(l.w / l.h - a / b) < 0.01 && !frameIs(l, 'circle');
  };
  const photoUi = (l: PhotoLayer, n: number) => {
    const shot = ed.shots.find((s) => s.id === l.shotId);
    const pair = !!l.pairId;
    const T = l.tone;
    return (
      sec('photo', '写真', `
      ${n === 1 ? `<div class="mn-shot"><span class="mn-th" data-thumb="${esc(l.shotId ?? '')}"></span><div><b>${l.shotId ? esc(shot?.label ?? '写真') : 'まだ写真がありません'}</b>
        <div class="mn-chips">${act('shot', 'swap', '写真を選ぶ', l.shotId ? '入れ替え' : '写真を選ぶ')}</div></div></div>` : ''}
      ${pair ? tgl('前後を一緒に直す', 'link', ed.link, '大きさ・位置・ぼかしなど。明るさ・色味は、切っていてもいつも同じ値です') : ''}
      ${n === 1 && l.shotId ? `<div class="mn-chips">${act('crop', 'move', '枠の中で写真を動かす', '枠の中で動かす')}${act('auto', 'wand', '手で動かした分を外して、自動の位置に戻す', '自動の位置に戻す')}</div>` : ''}
      ${slider('大きさ', 'adjust.zoom', l.adjust.zoom, 30, 400, 1, 100, '%')}
      ${slider('傾き', 'adjust.rot', l.adjust.rot, -20, 20, 0.1, 1, '°')}
      <div class="mn-row"><span>寄り</span><select data-f="part" data-null aria-label="寄りの部位"><option value="">なし（顔全体）</option>${(Object.keys(PART_LABEL) as Part[]).map((p) => `<option value="${p}" ${l.part === p ? 'selected' : ''}>${PART_LABEL[p]}</option>`).join('')}</select></div>`) +
      sec('hide', '目元ぼかし・背景', `${tgl('目元をぼかす', 'blurEyes', l.blurEyes)}${slider('背景の黒', 'blackBg', l.blackBg, 0, 100, 1, 1, '%')}`) +
      sec('label', '時期ラベル', `${tgl('時期ラベルを付ける', 'label', !!l.label)}${l.label ? `
        ${n === 1 ? `<label class="mn-row"><span>文字</span><input type="text" data-f="label.text" value="${esc(l.label.text)}"></label><div class="mn-chips">${['BEFORE', 'AFTER', '術前', '術後', '術後1M'].map((t) => `<button class="mn-chip s" data-set="label.text" data-v='"${t}"'>${t}</button>`).join('')}</div>` : ''}
        ${seg('形', 'label.style', l.label.style, [['corner', '文字だけ'], ['band', '帯'], ['box', '文字の背景']])}
        <div class="mn-row"><span>位置</span><div class="mn-pos">${(['tl', 'tc', 'tr', 'bl', 'bc', 'br'] as const).map((p) => `<button class="${l.label!.pos === p ? 'on' : ''}" data-set="label.pos" data-v='"${p}"' aria-label="${{ tl: '左上', tc: '上の中央', tr: '右上', bl: '左下', bc: '下の中央', br: '右下' }[p]}"></button>`).join('')}</div></div>
        ${slider('大きさ', 'label.size', l.label.size, 1.5, 10, 0.1, 1, '%')}${colors('文字の色', 'label.color', l.label.color)}${l.label.style !== 'corner' ? colors('帯の色', 'label.bandColor', l.label.bandColor ?? '#111111') : ''}
        ${n === 1 ? `<div class="mn-chips">${act('freeLabel', 'text', '時期ラベルを普通のテキストにして、自由に動かす', 'テキストとして切り離す')}</div>` : ''}` : ''}`, false) +
      sec('frame', '枠の形・枠線', `
        <div class="mn-row"><span>形</span><div class="mn-chips">${[['4/5', '4:5'], ['1/1', '1:1'], ['3/4', '3:4'], ['9/16', '9:16'], ['16/9', '16:9'], ['circle', '丸']]
          .map(([k, t]) => `<button class="mn-chip s ${frameIs(l, k) ? 'on' : ''}" data-a="ar:${k}" aria-label="枠の形を${t}にする">${t}</button>`).join('')}</div></div>
        <p class="mn-note">四辺のつまみを動かすと、好きな縦横比にできます。</p>
        ${slider('角の丸み', 'radius', l.radius, 0, Math.ceil(Math.min(l.w, l.h) / 2))}${tgl('枠線を付ける', 'border', !!l.border)}${l.border ? colors('線の色', 'border.color', l.border.color) + slider('線の太さ', 'border.width', l.border.width, 1, 40) : ''}`) +
      sec('photo2', `詳しく${toneUsed(l) ? '<em>調整あり</em>' : ''}`, `
        ${pair ? slider('前後の色をそろえる', 'colorMatch', l.colorMatch, 0, 100, 1, 100, '%') : ''}
        <p class="mn-sub">明るさ・色味</p><p class="mn-note">初めは調整なしです。${pair ? '術前・術後には同じ値がかかります。' : ''}使った作品は、書き出す前に一度だけ確認が出ます。</p>
        ${slider('明るさ', 'tone.brightness', T.brightness, -100, 100)}${slider('コントラスト', 'tone.contrast', T.contrast, -100, 100)}${slider('彩度', 'tone.saturation', T.saturation, -100, 100)}${slider('色温度', 'tone.warmth', T.warmth, -100, 100)}
        <div class="mn-chips">${act('tone0', 'undo', '明るさ・色味を調整なしに戻す', '調整なしに戻す', !toneUsed(l))}</div>`, false)
    );
  };

  const kindUi = (l: Layer, n: number): string => {
    if (l.kind === 'text') return textUi(l, n);
    if (l.kind === 'photo') return photoUi(l, n);
    if (l.kind === 'shape') {
      const line = isLine(l) || l.shape === 'chevron';
      const ready = line ? '' : `${colors('塗り', 'fill', l.fill, '塗らない')}${tgl('線を付ける', 'stroke', !!l.stroke)}`;
      return sec('shape', '図形', `${ready}${l.stroke || line ? colors('線の色', 'stroke.color', l.stroke?.color ?? '#111111') + slider('線の太さ', 'stroke.width', l.stroke?.width ?? 6, 1, 60) : ''}${l.shape === 'rect' ? slider('角の丸み', 'radius', l.radius, 0, 300) : ''}`);
    }
    if (l.kind === 'image')
      return sec('image', '画像', `${n === 1 ? `<div class="mn-chips">${act('img', 'swap', '別の画像に入れ替える', '入れ替え')}</div>` : ''}
        ${seg('切り取り', 'clip', l.clip, [['none', 'なし'], ['circle', '丸'], ['rounded', '角丸'], ['square', '四角']])}
        ${l.clip === 'rounded' ? slider('角の丸み', 'radius', l.radius, 0, 300) : ''}
        ${tgl('枠線を付ける', 'border', !!l.border)}${l.border ? colors('線の色', 'border.color', l.border.color) + slider('線の太さ', 'border.width', l.border.width, 1, 60) : ''}`);
    return sec('logo', 'ロゴ', `<div class="mn-chips">${LOGO_SHAPES.map((s) => `<button class="mn-chip ${s.id === l.logoId ? 'on' : ''}" data-set="logoId" data-v='"${s.id}"'>${s.label}</button>`).join('')}</div>
      ${LOGO_SHAPES.find((s) => s.id === l.logoId)?.tint === false ? '' : colors('色', 'color', (l as LogoLayerEx).color ?? '#ffffff')}`);
  };

  const pageUi = (p: Page) => `<div class="mn-ph"><b>ページ</b><small>何も選んでいないときの設定</small></div>
    ${sec('psize', '大きさ', `<div class="mn-sizes">${SIZES.map((s) => `<button class="${p.w === s.w && p.h === s.h ? 'on' : ''}" data-size="${s.w}x${s.h}"><i style="aspect-ratio:${s.w}/${s.h}"></i><b>${s.label}</b><small>${s.w}×${s.h}</small></button>`).join('')}</div>
      <div class="mn-nums">${num('幅', 'page.w', p.w)}${num('高さ', 'page.h', p.h)}</div>
      ${ed.doc.pages.length > 1 ? `<div class="mn-row"><span>変える範囲</span><div class="mn-seg"><button class="${pageScope === 'one' ? 'on' : ''}" data-scope="one">このページ</button><button class="${pageScope === 'all' ? 'on' : ''}" data-scope="all">全ページ</button></div></div>` : ''}
      ${tgl('中身も大きさに合わせる', 'pageFit', pageFit)}`)}
    ${sec('pbg', '背景', `${colors('色', 'page.bg', p.bg, '透明')}
      <div class="mn-chips">${act('bgImg', 'photos', '背景に画像を敷く', p.bgImage ? '画像を替える' : '画像を敷く')}${p.bgImage ? act('bgDel', 'trash', '背景の画像を外す', '外す') : ''}</div>
      ${p.bgImage ? seg('合わせ方', 'page.bgImage.fit', p.bgImage.fit, [['cover', 'いっぱいに'], ['contain', '全体を見せる']]) : ''}`)}
    ${sec('doc', '作品', `<label class="mn-row"><span>名前</span><input type="text" data-f="doc.name" value="${esc(ed.doc.name)}" placeholder="名前なし"></label>`, false)}`;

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
    const html = S.length ? head(S) + (same ? kindUi(S[0], S.length) : '') + place(S) : pageUi(ed.page);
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
  const obj = () => ({ ...(ed.selected[0] ?? {}), page: ed.page, doc: ed.doc });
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
      if (i.value !== s) i.value = s;
    });
    structure = ''; // 値が変わったので、次は必ず作り直す
  };
  el.addEventListener('pointerdown', () => (down = true));
  const release = () => (down = false);
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  el.addEventListener('toggle', (e) => {
    const d = e.target as HTMLDetailsElement;
    if (d.dataset.sec) opened.set(d.dataset.sec, d.open);
  }, true);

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
    if (f === 'name') return { ...l, name: String(v) || undefined };
    if (f.startsWith('lineColors.') && l.kind === 'text') {
      const c = { ...l.lineColors };
      const i = Number(f.split('.')[1]);
      if (v == null) delete c[i];
      else c[i] = String(v);
      return { ...l, lineColors: c };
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
    return n.kind === 'text' && !/^(color|lineColors|band\.(color|radius)|stroke|opacity|[xy]$)/.test(f) ? fitText(n) : n;
  };
  /** 切り取らない画像は、元の縦横比に戻す */
  const natural = (l: Extract<Layer, { kind: 'image' }>) => {
    const i = ed.ctx.image(l.src);
    if (!i) return l;
    const ar = ('naturalWidth' in i ? i.naturalWidth : i.width) / ('naturalHeight' in i ? i.naturalHeight : i.height) || 1;
    const w = Math.min(l.w, l.h * ar), h = w / ar;
    return { ...l, w, h, x: l.x + (l.w - w) / 2, y: l.y + (l.h - h) / 2 };
  };
  const apply = (f: string, v: unknown, live: boolean) => {
    if (f.startsWith('page.')) ed.edit((p) => put(p, f.slice(5), v), live);
    else if (f === 'doc.name') ed.setDoc({ ...ed.doc, name: String(v) }, live);
    else if (ed.selected[0]?.kind === 'photo' && ed.selected.every((l) => l.kind === 'photo') && /^(adjust|label|radius|border|tone|colorMatch|blackBg|blurEyes|part)/.test(f)) {
      // ペアの両方を選んでいるときに 2 回かからないよう、片方ずつに絞る
      const seen = new Set<string>();
      const ids = ed.selected.filter((l) => {
        const k = (l as PhotoLayer).pairId;
        if (!k || !ed.link) return true;
        return seen.has(k) ? false : !!seen.add(k);
      });
      ed.editPhoto(ids.map((l) => l.id), (l) => put(l, f, v), live);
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
    if (k === 'blurEyes') return apply('blurEyes', on, false);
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
    const b = (e.target as Element).closest<HTMLElement>('button');
    if (!b) return;
    const d = b.dataset;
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
    switch (d.a) {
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
        ed.crop = one.id;
        return ed.emit('view');
      case 'auto': return apply('adjust', { zoom: 1, dx: 0, dy: 0, rot: 0 }, false);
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
