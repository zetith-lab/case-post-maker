/** シンプルの写真の画面：院のテンプレ・組み合わせ・並べ方を選び、入れ替え・ラベル・ぼかし・背景を決める。位置・色は、今の調整画面（editor.ts）で直す */
import { ANGLE_LABEL, poseDistance, shotLabel, type Shot } from '../classify';
import { findLayer, updateLayers } from '../doc/model';
import { drawLabel, renderPage } from '../doc/render';
import type { CaseType, Page, PhotoLabel, PhotoLayer } from '../doc/types';
import { openEditor } from '../editor';
import { ruleOf } from '../finish';
import { icon } from '../icons';
import { newSide, PART_LABEL, type Part, type Side } from '../render';
import { bindSwitch, skeleton, switchHtml, toast } from '../ui/motion';
import { dialHtml } from '../ui/dial';
import { openManage } from './manage';
import * as PF from '../profile';
import { openExport } from './export';
import { fetchAhead } from './files';
import { bar, bindLoad, esc, loadLine, num, on, overlay, pic, put, thumbOf, unitName, view } from './parts';
import { again, backToPatient, cancelLoad } from './patient';
import { COMBOS, FREE_N, LAYS, MAX_SIDE, MIN_SIDE, recipeOf, sizeOf, SIZES, type Combo, type Lay } from './recipe';
import { choose, templates } from './types';
import { afterRounds, allPhotos, assign, canRedo, canUndo, clinicName, commit, ctx, entry, host, labelFor, lacks, loading, photosOf, rebuild, relay, roundShort, S, setEntry, shotOf, step, store, textFor, textOf, typeNow, unitsOf } from './state';

let sheetOpen = false;
const POS: [PhotoLabel['pos'], string][] = [['bl', '左下'], ['br', '右下'], ['tl', '左上'], ['tr', '右上']];
/** 選んだ枠の候補に出す撮影回（枠を選び直すと、入っている写真の回に戻る） */
let pool: { sel: string; round: number } | null = null;
const roundOf = (l: PhotoLayer) => S.rounds.findIndex((r) => r.shots.some((s) => s.id === l.shotId));
const side = (l: PhotoLayer) => {
  const r = S.rounds[roundOf(l)] ?? (l.role === 'before' ? null : S.rounds[S.o.after]);
  return r ? roundShort(r) : l.role === 'before' ? '術前' : '術後';
};
const layerOf = (id: string) => findLayer(S.doc!, id)!.layer as PhotoLayer;
const mateOf = (l: PhotoLayer) => allPhotos(S.doc!).find((x) => x.id !== l.id && x.pairId === l.pairId && !!l.pairId && x.role !== l.role);
const poolRound = (l: PhotoLayer) => {
  if (pool?.sel === l.id) return pool.round;
  const i = roundOf(l);
  return i >= 0 ? i : l.role === 'before' ? S.rounds.findIndex((r) => r.isBefore) : S.o.after;
};
/** 入れ替えの候補。同じ向き・もう一方の写真と向きが近い順 */
function candidates(l: PhotoLayer): Shot[] {
  const ref = shotOf(mateOf(l)?.shotId ?? null) ?? shotOf(l.shotId);
  const rank = (s: Shot) => (s.skip ? 2 : s.angle === l.angleHint ? 0 : 1);
  return [...(S.rounds[poolRound(l)]?.shots ?? [])].sort((x, y) => rank(x) - rank(y) || (ref ? poseDistance(x, ref) - poseDistance(y, ref) : 0));
}

export function openPhotos() {
  if (!S.doc || loading()) return drawWaiting();
  draw();
}

function drawWaiting() {
  const root = view('as-photos', () => `${bar('photos', 'patient')}<main class="main"><div><h1>${loading() ? '写真を読み込み中' : '写真がありません'}</h1><small>${loading() ? '終わると、前回と同じ形で写真が入ります' : '撮影回を選び直してください'}</small></div>${loadLine()}${loading() ? skeleton(1, 420) : ''}</main>`);
  bindLoad(root);
  on(root, '[data-go="patient"]', backToPatient);
  on(root, '[data-stop]', cancelLoad);
  on(root, '[data-retry]', () => void again());
}

const seg = (key: string, list: [string, string][], now: string, label: string) =>
  `<div class="sg" role="group" aria-label="${label}">${list.map(([k, t]) => `<button data-${key}="${k}" aria-pressed="${k === now}" class="${k === now ? 'on' : ''}">${t}</button>`).join('')}</div>`;
/** テンプレの形の小さな絵 */
function mini(t: CaseType): string {
  const split = t.arrangement === 'split', n = t.slots.length;
  const [W, H] = split ? [t.w * n + (n - 1) * t.w * 0.12, t.h] : [t.w, t.h];
  const m = Math.max(W, H) * 0.02;
  return `<svg class="mini" viewBox="0 0 ${W} ${H}" aria-hidden="true">${t.slots.map((s, i) => `<rect x="${(split ? i * t.w * 1.12 : s.x) + m}" y="${s.y + m}" width="${s.w - m * 2}" height="${s.h - m * 2}"/>`).join('')}</svg>`;
}
const tplSub = (t: CaseType) => {
  const r = recipeOf(t);
  return `${r.lay === 'split' ? '1枚ずつ' : r.lay === 'lr' ? '左右で1枚' : '上下で1枚'}・${sizeOf(r.w, r.h) || `${r.w}×${r.h}`}`;
};
function strip(): string {
  const c = entry.clinicId;
  return `<section class="tpls"><div class="tpls-h"><label><b>テンプレ</b><select data-clinic aria-label="院を変える"><option value="" ${c ? '' : 'selected'}>全院</option>${PF.clinics.map((x) => `<option value="${esc(x.id)}" ${x.id === c ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    <span><button class="ln s" data-keep>${icon('plus', 18)}今の形を残す</button><button class="ln s" data-manage>${icon('sliders', 18)}整理</button></span></div>
    <div class="tpls-l">${templates().map((t) => `<button data-type="${t.id}" aria-pressed="${t.id === S.type!.id}" class="${t.id === S.type!.id ? 'on' : ''}">${mini(t)}<span><b>${esc(t.name)}</b><small>${tplSub(t)}</small></span></button>`).join('')}</div></section>`;
}

function draw() {
  const doc = S.doc!, r = recipeOf(S.type!);
  const multi = r.combo !== 'pair';
  fetchAhead();
  // 組み合わせを選んだときは、いつも 1 つの枠を選んでおき、写真の候補を横に出す
  if (multi && !S.sel) S.sel = allPhotos(doc)[0].id;
  const us = unitsOf(doc);
  const n = us.filter((u) => !S.off.has(u[0].id)).reduce((v, u) => v + u.length, 0);
  const h = us.length > 2 ? 320 : 560;
  const cell = (p: Page) => `<span class="ph ${!p.bg ? 'clear' : ''}" data-pg="${p.id}" data-h="${h}" style="--r:${p.w / p.h}">${pic(doc, p, h)}${photosOf(p)
    .map((l) => `<button class="hit ${S.sel === l.id ? 'on' : ''}" style="left:${(l.x / p.w) * 100}%;top:${(l.y / p.h) * 100}%;width:${(l.w / p.w) * 100}%;height:${(l.h / p.h) * 100}%" data-sel="${l.id}" aria-pressed="${S.sel === l.id}" aria-label="${side(l)}・${ANGLE_LABEL[l.angleHint ?? 'front']}の写真を選ぶ"></button>`)
    .join('')}</span>`;
  const unit = (u: Page[]) => {
    const miss = lacks(u), use = !S.off.has(u[0].id);
    return `<section class="unit ${use ? '' : 'off'}"><div class="unit-h">${us.length === 1 ? '' : `<button class="ic" style="width:44px;margin:0 -10px" data-use="${u[0].id}" aria-pressed="${use}" aria-label="${unitName(u)}を書き出す" ${miss.length ? 'disabled' : ''}><span class="tick ${use ? 'on' : ''}">${icon('check', 14)}</span></button>`}
      <span><b>${unitName(u)}</b>${miss.length ? `　<small class="warn">${[...new Set(miss.map(side))].join('・')} の写真がありません</small>` : ''}</span>
      <button class="ln s" data-edit="${(u.flatMap(photosOf).find((l) => l.id === S.sel) ?? photosOf(u[0])[0]).id}" ${miss.length === u.flatMap(photosOf).length ? 'disabled' : ''}>${icon('sliders', 18)}調整</button></div><div class="shots ${u.length > 1 && u[0].w / u[0].h > 1.4 ? 'col' : ''}" style="--n:${Math.min(3, u.length)}">${u.map(cell).join('')}</div></section>`;
  };
  const rounds = afterRounds();
  const at = host.app.querySelector('.tpls-l')?.scrollLeft;
  const go = `<button class="go" data-export ${n ? '' : 'disabled'}>${n ? `${n} 枚を書き出す` : '書き出す写真がありません'}</button>`;
  const units = `<div class="units ${us.length > 2 ? 'n6' : us.length === 2 ? 'n2' : 'n1'}">${us.map(unit).join('')}</div>`;
  const root = view('as-photos', () => `${bar('photos', 'patient', `<button class="ic" data-undo aria-label="取り消す" ${canUndo() ? '' : 'disabled'}>${icon('undo')}</button><button class="ic" data-redo aria-label="やり直す" ${canRedo() ? '' : 'disabled'}>${icon('redo')}</button>`)}
    ${strip()}<div class="two pull ${sheetOpen ? 'open' : ''}"><main class="main">${loadLine()}
      ${rounds.length > 1 && r.combo !== 'free' && r.combo !== 'before2' ? `<div class="ar"><b>術後の回</b>${seg('after', rounds.map(({ r: x, i }) => [String(i), esc(roundShort(x))]), String(S.o.after), '術後の回')}</div>` : ''}
      ${multi ? `<div class="mid">${units}<div class="pk">${chosen()}</div></div>` : `${units}<small>写真を押すと、入れ替えの候補が出ます</small>`}</main>
    <aside class="side"><button class="ic side-x" data-close aria-label="閉じる">${icon('close')}</button>${S.sel && !multi ? chosen() : common()}<div class="end">${go}</div></aside>
    <div class="as-foot"><button class="sub" data-open>${icon('sliders', 18)}設定</button>${go}</div></div>`);
  const row = root.querySelector<HTMLElement>('.tpls-l')!;
  // 描き直しても列の位置を保つ。開いたときは、使っているテンプレが見える所まで送る
  row.scrollLeft = at ?? Math.max(0, (row.querySelector<HTMLElement>('.on')?.offsetLeft ?? 0) - 120);
  bindLoad(root);
  bind(root);
}

let more = false;
const PARTS: [string, string][] = [['', '全体'], ...(['eyes', 'nose', 'mouth', 'chin'] as Part[]).map((k): [string, string] => [k, PART_LABEL[k].replace(/・.*/, '')])];
/* ---------- 右の欄：全部の写真 ---------- */
let other = false;
function common(): string {
  const all = allPhotos(S.doc!), t = S.type!, r = recipeOf(t);
  const lb = (role: 'before' | 'after') => all.some((l) => l.label && (l.role === 'before') === (role === 'before'));
  const parts = new Set(all.map((l) => l.part ?? ''));
  const size = other ? 'x' : sizeOf(r.w, r.h) || 'x';
  const clear = !!all[0].clear;
  return `<div class="set"><h4>組み合わせ</h4>${seg('combo', COMBOS, r.combo, '組み合わせ')}${r.combo === 'free' ? `<div class="set-r"><span>枚数</span>${seg('n', FREE_N.map((x) => [String(x), String(x)]), String(r.n), '枚数')}</div>` : ''}</div>
    <div class="set"><h4>並べ方</h4>${seg('lay', LAYS, r.lay, '並べ方')}${r.lay !== 'split' && r.n > 1 ? `<label class="set-r"><span>すき間</span>${dialHtml('data-gap', { min: 0, max: 60, step: 2, value: r.gap, label: 'すき間' })}<output>${r.gap}</output></label>
      ${r.gap && r.color && !clear ? `<div class="set-r"><span>すき間の色</span>${seg('color', [['#ffffff', '白'], ['#000000', '黒']], r.color, 'すき間の色')}</div>` : ''}` : ''}</div>
    <div class="set"><h4>大きさ${r.lay === 'split' ? '（1枚分）' : ''}</h4>${seg('size', [...SIZES.map(([k]): [string, string] => [k, k]), ['x', 'ほか']], size, '大きさ')}${size === 'x' ? `<div class="set-r wd"><label>幅<input data-w inputmode="numeric" value="${r.w}"></label><label>高さ<input data-hh inputmode="numeric" value="${r.h}"></label></div><small>Canva で写真欄を選び、「配置」に出る幅と高さ</small>` : ''}</div>
    <div class="set"><h4>寄り（全部の写真）</h4>${seg('part', PARTS, parts.size === 1 ? [...parts][0] : '-', '寄り')}</div>
    <div><div class="opt"><span>時期ラベル</span>${switchHtml('lb', all.some((l) => l.label), '時期ラベル')}</div>
      ${lb('before') || lb('after') ? `<div class="set-r wd">${lb('before') ? `<label>術前<input data-wordb value="${esc(textFor('before'))}"></label>` : ''}${lb('after') ? `<label>術後<input data-word value="${esc(textFor('after'))}"></label>` : ''}</div>` : ''}
      ${all.some((l) => l.label) && all.every((l) => l.label?.style !== 'band') ? `<div class="set-r"><span>位置</span>${seg('posall', POS, new Set(all.map((l) => l.label?.pos ?? '')).size === 1 ? all[0].label!.pos : '-', '時期ラベルの位置')}</div>` : ''}
      <div class="opt"><span>目元ぼかし</span>${switchHtml('bl', all.every((l) => l.blurEyes), '目元ぼかし')}</div>
      <label class="set-r"><span>背景の黒</span>${dialHtml('data-black', { min: 0, max: 100, step: 5, value: all[0].blackBg, label: '背景の黒', off: clear })}<output>${all[0].blackBg}%</output></label></div>
    <details class="more" ${more ? 'open' : ''}><summary>くわしく</summary><div class="opt"><span>背景を透明にする</span>${switchHtml('cb', clear, '背景を透明にする')}</div>
      ${r.lay !== 'split' && r.n > 1 ? `<div class="opt"><span>すき間を透明にする</span>${switchHtml('cg', clear || r.color === null, 'すき間を透明にする')}</div>` : ''}<small>透明にすると、PNG で書き出します</small></details>`;
}
/* ---------- 写真を選んでいるとき ---------- */
function chosen(): string {
  const l = layerOf(S.sel!), multi = recipeOf(S.type!).combo !== 'pair';
  const all = candidates(l), six = all.slice(0, 6), at = poolRound(l);
  const now = shotOf(l.shotId);
  if (now && all.includes(now) && !six.includes(now)) six[5] = now;
  const rs = S.rounds.map((r, i) => ({ r, i })).filter((x) => x.r.shots.length);
  return `<div class="hd"><h3>${multi ? '選んだ枠に入れる写真' : `${esc(side(l))}・${ANGLE_LABEL[l.angleHint ?? 'front']}`}</h3>${multi ? '' : `<button class="ic" data-sel="" aria-label="選ぶのをやめる" style="margin:-12px">${icon('close', 18)}</button>`}</div>
      ${multi && rs.length > 1 ? seg('pool', rs.map(({ r, i }) => [String(i), esc(roundShort(r))]), String(at), '撮影回') : ''}
      ${all.length ? `<small>同じ向きの写真が先です。長く押すと大きく見られます</small>
      <div class="cnd">${six.map((s) => `<button data-swap="${s.id}" class="${s.id === l.shotId ? 'on' : ''}" aria-label="${shotLabel(s)}の写真にする">${put(thumbOf(s, 240, 320))}<span>${shotLabel(s).replace(/（.*/, '')}</span></button>`).join('')}</div>
      <button class="ln s" data-all>${icon('grid', 18)}<span>${num(all.length)} 枚すべてから選ぶ</span></button>` : '<small class="warn">写真がありません</small>'}
      <div class="set"><h4>この枠の寄り</h4>${seg('part1', PARTS, l.part ?? '', 'この枠の寄り')}</div>
      <div><div class="opt"><span>この写真の時期ラベル</span>${switchHtml('lb1', !!l.label, 'この写真の時期ラベル')}</div>
      ${l.label && l.label.style !== 'band' ? seg('pos', POS, l.label.pos, '時期ラベルの位置') : ''}</div>
      ${l.shotId ? `<button class="sub" data-edit="${l.id}">${icon('sliders', 18)}位置・ぼかし・色を調整</button>` : ''}`;
}

/* ---------- 動き ---------- */
const edit = (ids: string[], p: Parameters<typeof updateLayers>[2]) => (commit(updateLayers(S.doc!, ids, p)), draw());
const ids = () => allPhotos(S.doc!).map((l) => l.id);

const swap = (shotId: string) => (assign(S.sel!, shotId), draw());
const relayout = (p: Parameters<typeof relay>[0]) => ((pool = null), relay(p), draw());
/** 寄りを変える。前後の組は必ず同じ寄りにし、動かした位置は戻す */
function setPart(list: PhotoLayer[], part: Part | null) {
  const pairs = new Set(list.map((l) => l.pairId));
  edit(allPhotos(S.doc!).filter((l) => list.includes(l) || (l.pairId && pairs.has(l.pairId))).map((l) => l.id), { part, adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 } });
}
/** バーを動かしている間は、絵だけを描き直す（離したときに 1 手にする） */
let raf = 0;
function live(root: HTMLElement, p: Parameters<typeof updateLayers>[2]) {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    const d = updateLayers(S.doc!, ids(), p);
    root.querySelectorAll<HTMLElement>('[data-pg]').forEach((e) => {
      const pg = d.pages.find((x) => x.id === e.dataset.pg);
      if (pg) e.querySelector('canvas')?.replaceWith(renderPage(pg, ctx, { scale: Math.min(1, (Number(e.dataset.h) * 2) / pg.h), pages: d.pages }));
    });
  });
}

function bind(root: HTMLElement) {
  on(root, '[data-go="patient"]', backToPatient);
  on(root, '[data-undo]', () => step(-1) && draw());
  on(root, '[data-redo]', () => step(1) && draw());
  on(root, '[data-retry]', () => void again());
  on(root, '[data-sel]', (b) => select(b.dataset.sel || null));
  on(root, '[data-use]', (b) => {
    const off = new Set(S.off), id = b.dataset.use!;
    off.has(id) ? off.delete(id) : off.add(id);
    commit(S.doc!, off);
    draw();
  });
  on(root, '[data-edit]', (b) => adjust(b.dataset.edit!));
  on(root, '[data-all]', () => chooseAll());
  on(root, '[data-export]', () => openExport());
  on(root, '[data-open]', () => ((sheetOpen = true), draw()));
  on(root, '[data-close]', () => ((sheetOpen = false), (S.sel = null), draw()));
  on(root, '[data-type]', (b) => ((pool = null), (other = false), choose(templates().find((t) => t.id === b.dataset.type)!), draw()));
  on(root, '[data-manage]', () => openManage('types'));
  on(root, '[data-keep]', () => void keepNow());
  on(root, '[data-combo]', (b) => relayout({ combo: b.dataset.combo as Combo }));
  on(root, '[data-n]', (b) => relayout({ n: Number(b.dataset.n) }));
  on(root, '[data-lay]', (b) => relayout({ lay: b.dataset.lay as Lay }));
  on(root, '[data-color]', (b) => relayout({ color: b.dataset.color! }));
  on(root, '[data-size]', (b) => {
    const z = SIZES.find(([k]) => k === b.dataset.size);
    other = !z;
    z ? relayout({ w: z[1], h: z[2] }) : draw();
  });
  on(root, '[data-part]', (b) => setPart(allPhotos(S.doc!), (b.dataset.part || null) as Part | null));
  on(root, '[data-part1]', (b) => setPart([layerOf(S.sel!)], (b.dataset.part1 || null) as Part | null));
  on(root, '[data-pool]', (b) => ((pool = { sel: S.sel!, round: Number(b.dataset.pool) }), draw()));
  on(root, '[data-posall]', (b) => {
    let d = S.doc!;
    for (const l of allPhotos(d)) if (l.label) d = updateLayers(d, l.id, { label: { ...l.label, pos: b.dataset.posall as PhotoLabel['pos'] } });
    commit(d);
    draw();
  });
  on(root, '[data-pos]', (b) => edit([S.sel!], { label: { ...layerOf(S.sel!).label!, pos: b.dataset.pos as PhotoLabel['pos'] } }));
  on(root, '[data-after]', (b) => {
    const i = Number(b.dataset.after);
    if (i === S.o.after) return;
    pool = null;
    rebuild({ after: i, afterLabel: S.rounds[i].label, word: undefined });
    draw();
  });
  root.querySelector<HTMLDetailsElement>('.more')?.addEventListener('toggle', (e) => (more = (e.target as HTMLDetailsElement).open));
  const range = (q: string, input: (v: number) => void, done: (v: number) => void, unit = '') => {
    const e = root.querySelector<HTMLInputElement>(q);
    if (!e) return;
    e.oninput = () => ((e.closest('.dl')!.nextElementSibling!.textContent = e.value + unit), input(Number(e.value)));
    e.onchange = () => (cancelAnimationFrame(raf), done(Number(e.value)));
  };
  range('[data-black]', (v) => live(root, { blackBg: v }), (v) => edit(ids(), { blackBg: v }), '%');
  range('[data-gap]', () => {}, (v) => relayout({ gap: v }));
  root.querySelectorAll<HTMLElement>('[data-swap]').forEach((b) => {
    const id = b.dataset.swap!;
    let timer = 0, long = false;
    const big = () => ((long = true), look(id, () => swap(id)));
    b.onpointerdown = (e) => {
      long = false;
      if (e.button === 0) timer = window.setTimeout(big, 500);
    };
    b.onpointerup = b.onpointerleave = b.onpointercancel = () => clearTimeout(timer);
    b.oncontextmenu = (e) => (e.preventDefault(), clearTimeout(timer), long || big());
    b.onclick = () => long || swap(id);
  });
  const change = (q: string, f: (v: string) => void) => {
    const e = root.querySelector<HTMLSelectElement | HTMLInputElement>(q);
    if (e) e.onchange = () => f(e.value);
  };
  change('[data-clinic]', (v) => (setEntry({ clinicId: v }), draw()));
  const wh = () => {
    const [w, h] = ['[data-w]', '[data-hh]'].map((q) => Math.round(Number(root.querySelector<HTMLInputElement>(q)!.value.normalize('NFKC'))));
    if (![w, h].every((n) => n >= MIN_SIDE && n <= MAX_SIDE)) return toast(`幅と高さは ${MIN_SIDE}〜${MAX_SIDE} の数字で入れてください`, { error: true });
    relayout({ w, h });
  };
  change('[data-w]', wh);
  change('[data-hh]', wh);
  // 空にすると、院の言葉づかいに戻る
  const words = (o: Partial<typeof S.o>) => {
    S.o = { ...S.o, ...o };
    let d = S.doc!;
    for (const l of allPhotos(d)) if (l.label) d = updateLayers(d, l.id, { label: { ...l.label, text: textOf(l) } });
    commit(d);
    draw();
  };
  change('[data-word]', (v) => words({ word: v.trim() || undefined }));
  change('[data-wordb]', (v) => words({ wordB: v.trim() || undefined }));
  root.querySelectorAll<HTMLElement>('.m-switch').forEach((s) =>
    bindSwitch(s, (v) => {
      if (s.id === 'bl') edit(ids(), { blurEyes: v });
      if (s.id === 'cb') {
        const d = updateLayers(S.doc!, ids(), { clear: v || undefined });
        S.type = { ...S.type!, clear: v };
        const c = recipeOf(S.type).color;
        commit({ ...d, pages: d.pages.map((p) => ({ ...p, bg: v ? null : S.type!.arrangement === 'split' ? '#000000' : c })) });
        draw();
      }
      if (s.id === 'cg') {
        if (allPhotos(S.doc!)[0].clear) return toast('背景を透明にしている間は、すき間も透明になります'), draw();
        relayout({ color: v ? null : '#ffffff', gap: recipeOf(S.type!).gap || 10 });
      }
      if (s.id === 'lb1') edit([S.sel!], { label: v ? newLabel(layerOf(S.sel!)) : null });
      if (s.id === 'lb') {
        let d = S.doc!;
        for (const l of allPhotos(d)) d = updateLayers(d, l.id, { label: v ? (l.label ?? newLabel(l)) : null });
        commit(d);
        draw();
      }
      host.app.querySelector<HTMLElement>(`#${s.id}`)?.focus({ preventScroll: true });
    }),
  );
}
const newLabel = (l: PhotoLayer): PhotoLabel | null => {
  const b = labelFor(l.role);
  return b && { ...b, text: textOf(l) };
};
/** 今の形を、院のテンプレに残す */
async function keepNow() {
  const name = prompt('テンプレの名前（例：全体＋目元）')?.trim();
  if (!name) return;
  try {
    const { id: _, builtin: _b, ...t } = typeNow();
    const made = await store.create({ ...t, name, clinics: entry.clinicId ? [entry.clinicId] : [] });
    S.type = made;
    commit(S.doc!);
    draw();
    toast(`「${name}」を${clinicName() ? `${clinicName()}の` : ''}テンプレに残しました`);
  } catch (e) {
    console.error(e);
    toast(`テンプレを残せませんでした。${String((e as Error).message ?? e)}`, { error: true, ms: 6000 });
  }
}
function select(id: string | null) {
  const multi = recipeOf(S.type!).combo !== 'pair';
  pool = null;
  S.sel = S.sel === id && !multi ? null : id;
  if (innerWidth <= 800 && !multi) sheetOpen = !!S.sel;
  draw();
}
document.addEventListener('keydown', (e) => {
  if (host?.screen() !== 'as-photos' || !S.doc || loading() || document.querySelector('.as-ov') || (e.target as Element).closest?.('input, select, textarea')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (step(e.shiftKey ? 1 : -1)) draw();
  } else if (e.key === 'Escape' && S.sel) select(null);
  else if (/^Arrow/.test(e.key)) {
    const all = ids();
    const i = S.sel ? all.indexOf(S.sel) : -1;
    const to = all[i < 0 ? 0 : i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1)];
    if (!to || to === S.sel) return;
    e.preventDefault();
    S.sel = to;
    draw();
    const b = host.app.querySelector<HTMLElement>(`.hit[data-sel="${to}"]`);
    b?.focus({ preventScroll: true });
    b?.scrollIntoView({ block: 'nearest' });
  }
});

/* ---------- 大きく見る・全部から選ぶ ---------- */
function look(id: string, pick: () => void) {
  const s = shotOf(id)!;
  const c = document.createElement('canvas');
  [c.width, c.height] = [s.photo.width, s.photo.height];
  c.getContext('2d')!.drawImage(s.photo, 0, 0);
  const o = overlay(shotLabel(s), `<div class="ov-b"><div class="ov-big">${put(c)}</div></div>`, '<button class="sub" data-pick>この写真にする</button>');
  on(o.el, '[data-pick]', () => (o.close(), pick()));
}
function chooseAll() {
  const l = layerOf(S.sel!);
  const all = candidates(l);
  const o = overlay(`${roundShort(S.rounds[poolRound(l)])}の ${all.length} 枚`, `<div class="ov-b"><div class="ov-all">${all.map((s) => `<button data-id="${s.id}" class="${s.id === l.shotId ? 'on' : ''}">${put(thumbOf(s, 280, 374))}<span>${shotLabel(s)}</span></button>`).join('')}</div></div>`);
  on(o.el, '[data-id]', (b) => look(b.dataset.id!, () => (o.close(), swap(b.dataset.id!))));
}

/* ---------- 調整（今の調整画面） ---------- */
function adjust(id: string) {
  const l = layerOf(id), m = mateOf(l);
  const pair = [l, ...(m ? [m] : [])].filter((x) => x.shotId && shotOf(x.shotId)).sort((x, y) => Number(x.role !== 'before') - Number(y.role !== 'before'));
  if (!pair.length) return;
  const pages = pair.map((x) => findLayer(S.doc!, x.id)!.page);
  const { w, h } = pair[0];
  const rule = ruleOf(w, h);
  const cells = pair.map((x): Side => {
    const s = newSide(shotOf(x.shotId)!);
    s.adj[rule] = { ...s.adj[rule], ...x.adjust };
    if (x.blurs?.shot === x.shotId) s.blurs = x.blurs.eyes.map((e) => ({ ...e }));
    return s;
  });
  // 同じページで上下に並ぶ型だけ、上下に見せる（別々に出す型も、横に並べると見くらべやすい）
  const stacked = pair.length > 1 && pages[0].id === pages[1].id && pair[0].y !== pair[1].y;
  let color = pair[0].colorMatch;
  const back = () => draw();
  host.setScreen('as-edit');
  openEditor(host.app, {
    title: ANGLE_LABEL[l.angleHint ?? 'front'] + (l.part ? `・${PART_LABEL[l.part]}` : ''),
    sub: `${S.type!.w}×${S.type!.h}`,
    angle: l.angleHint ?? 'front',
    cells,
    labels: pair.map((x) => textOf(x)),
    cols: stacked ? 1 : pair.length,
    rows: stacked ? 2 : 1,
    CW: w,
    CH: h,
    rule,
    part: l.part,
    blurOn: pair.some((x) => x.blurEyes),
    colorMatch: color,
    blurSize: 1,
    opts: (label) => ({ blurOn: l.blurEyes, blurStrength: 6, blurSize: 1, blackBg: l.blackBg > 0, blackLevel: l.blackBg / 100, colorMatch: color, labels: false, afterLabel: label }),
    drawLabel: (g, i, k) => {
      g.save();
      g.scale(k, k);
      drawLabel(g, pair[i], pages[i]);
      g.restore();
    },
    setColorMatch: (v) => (color = v),
    onCancel: back,
    onDone: (r) => {
      let d = S.doc!;
      for (const [i, x] of pair.entries()) {
        const c = r.cells[i];
        const moved = JSON.stringify(c.blurs) !== JSON.stringify(newSide(c.shot).blurs);
        d = updateLayers(d, x.id, {
          shotId: c.shot.id,
          adjust: { ...x.adjust, ...c.adj[rule] },
          blurEyes: r.blurOn,
          blurs: moved ? { shot: c.shot.id, eyes: c.blurs } : undefined,
          colorMatch: color,
        });
      }
      commit(d);
      back();
    },
  });
}
