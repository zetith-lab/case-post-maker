/** 写真：組ごとに確かめ、入れ替え・ラベル・ぼかし・背景を決める。位置・色は、今の調整画面（editor.ts）で直す */
import { ANGLES, ANGLE_LABEL, poseDistance, shotLabel, type Angle, type Shot } from '../classify';
import { swapShot } from '../doc/autofill';
import { findLayer, updateLayers } from '../doc/model';
import { drawLabel } from '../doc/render';
import { typeFromLayout } from '../doc/typestore';
import type { Page, PhotoLabel, PhotoLayer } from '../doc/types';
import { openEditor } from '../editor';
import { ruleOf } from '../finish';
import { icon } from '../icons';
import { newSide, PART_LABEL, type Part, type Side } from '../render';
import { bindSwitch, skeleton, switchHtml, toast } from '../ui/motion';
import { openEditType } from './edittype';
import { openExport } from './export';
import { fetchAhead } from './files';
import { startManual } from './manual-bridge';
import { bar, bindLoad, esc, loadLine, num, on, overlay, pic, placeOf, put, spec, thumbOf, unitName, view } from './parts';
import { again, backToPatient, cancelLoad } from './patient';
import { openTypes, pendingType } from './types';
import { afterRounds, allPhotos, befores, canRedo, canUndo, commit, host, labelFor, lacks, loading, photosOf, rebuild, roundShort, S, shotOf, step, textFor, unitsOf } from './state';

let sheetOpen = false;
const POS: [PhotoLabel['pos'], string][] = [['bl', '左下'], ['br', '右下'], ['tl', '左上'], ['tr', '右上']];
const side = (l: PhotoLayer) => (l.role === 'before' ? '術前' : S.rounds[S.o.after] ? roundShort(S.rounds[S.o.after]) : '術後');
const layerOf = (id: string) => findLayer(S.doc!, id)!.layer as PhotoLayer;
const mateOf = (l: PhotoLayer) => allPhotos(S.doc!).find((x) => x.id !== l.id && x.pairId === l.pairId && !!l.pairId);
const poolOf = (l: PhotoLayer) => (l.role === 'before' ? befores() : (S.rounds[S.o.after]?.shots ?? []));
/** 入れ替えの候補。同じ向き・もう一方の写真と向きが近い順 */
function candidates(l: PhotoLayer): Shot[] {
  const ref = shotOf(mateOf(l)?.shotId ?? null) ?? shotOf(l.shotId);
  const rank = (s: Shot) => (s.skip ? 2 : s.angle === l.angleHint ? 0 : 1);
  return [...poolOf(l)].sort((x, y) => rank(x) - rank(y) || (ref ? poseDistance(x, ref) - poseDistance(y, ref) : 0));
}

export function openPhotos() {
  if (!S.doc || loading()) return drawWaiting();
  draw();
}

function drawWaiting() {
  const t = pendingType();
  const root = view('as-photos', () => `${bar('photos', 'types')}<main class="main"><div><h1>${t ? esc(t.name) : '前回の続き'}</h1><small>読み込みが終わると、写真が入ります</small></div>${loadLine()}${skeleton(1, 420)}</main>`);
  bindLoad(root);
  on(root, '[data-go="types"]', openTypes);
  on(root, '[data-go="patient"]', backToPatient);
  on(root, '[data-stop]', cancelLoad);
  on(root, '[data-retry]', () => void again());
}

function draw() {
  const doc = S.doc!, type = S.type!;
  fetchAhead();
  const us = unitsOf(doc);
  const n = us.filter((u) => !S.off.has(u[0].id)).reduce((v, u) => v + u.length, 0);
  const h = us.length > 2 ? 320 : 560;
  const cell = (p: Page) => `<span class="ph" style="--r:${p.w / p.h}">${pic(doc, p, h)}${photosOf(p)
    .map((l) => `<button class="hit ${S.sel === l.id ? 'on' : ''}" style="left:${(l.x / p.w) * 100}%;top:${(l.y / p.h) * 100}%;width:${(l.w / p.w) * 100}%;height:${(l.h / p.h) * 100}%" data-sel="${l.id}" aria-pressed="${S.sel === l.id}" aria-label="${side(l)}・${ANGLE_LABEL[l.angleHint ?? 'front']}の写真を選ぶ"></button>`)
    .join('')}</span>`;
  const unit = (u: Page[]) => {
    const miss = lacks(u), use = !S.off.has(u[0].id);
    return `<section class="unit ${use ? '' : 'off'}"><div class="unit-h"><button class="ic" style="width:44px;margin:0 -10px" data-use="${u[0].id}" aria-pressed="${use}" aria-label="${unitName(u)}を書き出す" ${miss.length ? 'disabled' : ''}><span class="tick ${use ? 'on' : ''}">${icon('check', 14)}</span></button>
      <span><b>${unitName(u)}</b>${miss.length ? `　<small class="warn">${[...new Set(miss.map(side))].join('・')} の写真がありません</small>` : ''}</span>
      <button class="ln s" data-edit="${photosOf(u[0])[0].id}" ${miss.length === u.flatMap(photosOf).length ? 'disabled' : ''}>${icon('sliders', 18)}調整</button></div><div class="shots ${u.length > 1 && u[0].w / u[0].h > 1.4 ? 'col' : ''}" style="--n:${u.length}">${u.map(cell).join('')}</div></section>`;
  };
  const root = view('as-photos', () => `${bar('photos', 'types', `<button class="ic" data-undo aria-label="取り消す" ${canUndo() ? '' : 'disabled'}>${icon('undo')}</button><button class="ic" data-redo aria-label="やり直す" ${canRedo() ? '' : 'disabled'}>${icon('redo')}</button>`)}
    <div class="two pull ${sheetOpen ? 'open' : ''}"><main class="main"><div class="hd"><span><h1>${esc(type.name)}</h1><small>${placeOf(type).where}。${placeOf(type).use}</small></span><small>${spec(type)}</small></div>${loadLine()}
      <div class="units ${us.length > 2 ? 'n6' : us.length === 2 ? 'n2' : 'n1'}">${us.map(unit).join('')}</div></main>
    <aside class="side"><button class="ic side-x" data-close aria-label="閉じる">${icon('close')}</button>${S.sel ? chosen() : common(us)}<div class="end">${S.sel ? '' : `
      <button class="ln s" data-manual>${icon('layers', 18)}カスタムで続きを編集</button><button class="ln s" data-astype>${icon('star', 18)}この形を型にする</button>`}
      <button class="go" data-export ${n ? '' : 'disabled'}>${n ? `${n} 枚を書き出す` : '書き出す写真がありません'}</button></div></aside>
    <div class="as-foot"><button class="sub" data-open>${icon('sliders', 18)}設定</button><button class="go" data-export ${n ? '' : 'disabled'}>${n ? `${n} 枚を書き出す` : '書き出す写真がありません'}</button></div></div>`);
  bindLoad(root);
  bind(root);
}

/* ---------- 右の欄：何も選んでいないとき（全部の写真） ---------- */
function common(us: Page[][]): string {
  const all = allPhotos(S.doc!);
  const l0 = all[0];
  const hints = new Set(all.map((l) => l.angleHint));
  const part = all.find((l) => l.part)?.part;
  const rounds = afterRounds();
  return `<h3>全部の写真</h3><div>
      ${us.length === 1 && hints.size === 1 ? `<label class="opt"><span>向き</span><select data-angle>${ANGLES.map((a) => `<option value="${a}" ${a === l0.angleHint ? 'selected' : ''}>${ANGLE_LABEL[a]}</option>`).join('')}</select></label>` : ''}
      ${part ? `<label class="opt"><span>寄る部位</span><select data-part>${(Object.keys(PART_LABEL) as Part[]).map((k) => `<option value="${k}" ${k === part ? 'selected' : ''}>${PART_LABEL[k]}</option>`).join('')}</select></label>` : ''}
      ${rounds.length > 1 ? `<label class="opt"><span>術後の回</span><select data-after>${rounds.map(({ r, i }) => `<option value="${i}" ${i === S.o.after ? 'selected' : ''}>${esc(roundShort(r))}</option>`).join('')}</select></label>` : ''}
      <div class="opt"><span>時期ラベル</span>${switchHtml('lb', all.some((l) => l.label), '時期ラベル')}</div>
      ${all.some((l) => l.label && l.role !== 'before') ? `<label class="opt"><span>術後の時期ラベル</span><input data-word value="${esc(textFor('after'))}" style="width:168px"></label>` : ''}
      <div class="opt"><span>目元ぼかし</span>${switchHtml('bl', all.every((l) => l.blurEyes), '目元ぼかし')}</div>
      <div class="opt"><span>背景を黒く</span>${switchHtml('bg', all.every((l) => l.blackBg > 0), '背景を黒く')}</div></div>
      <small>写真を押すと、入れ替えの候補が出ます</small>`;
}
/* ---------- 右の欄：写真を選んでいるとき ---------- */
function chosen(): string {
  const l = layerOf(S.sel!);
  const all = candidates(l);
  const six = all.slice(0, 6);
  const now = shotOf(l.shotId);
  if (now && !six.includes(now)) six[5] = now;
  return `<div class="hd"><h3>${esc(side(l))}・${ANGLE_LABEL[l.angleHint ?? 'front']}</h3><button class="ic" data-sel="" aria-label="選ぶのをやめる" style="margin:-12px">${icon('close', 18)}</button></div>
      ${all.length ? `<small>同じ向きの写真が先です。押すとすぐ入れ替わります。長く押すと大きく見られます</small>
      <div class="cnd">${six.map((s) => `<button data-swap="${s.id}" class="${s.id === l.shotId ? 'on' : ''}" aria-label="${shotLabel(s)}の写真にする">${put(thumbOf(s, 240, 320))}<span>${shotLabel(s).replace(/（.*/, '')}</span></button>`).join('')}</div>
      <button class="ln s" data-all>${icon('grid', 18)}<span>${esc(side(l))}の ${num(all.length)} 枚すべてから選ぶ</span></button>` : `<small class="warn">${esc(side(l))}の写真がありません</small>`}<div class="hr"></div>
      <div><div class="opt"><span>この写真の時期ラベル</span>${switchHtml('lb1', !!l.label, 'この写真の時期ラベル')}</div>
      ${l.label && l.label.style !== 'band' ? `<label class="opt"><span>時期ラベルの位置</span><select data-pos>${POS.map(([k, t]) => `<option value="${k}" ${k === l.label!.pos ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}</div>
      ${l.shotId ? `<button class="sub" data-edit="${l.id}">${icon('sliders', 18)}位置・ぼかし・色を調整</button>` : ''}`;
}

/* ---------- 動き ---------- */
const edit = (ids: string[], p: Parameters<typeof updateLayers>[2]) => (commit(updateLayers(S.doc!, ids, p)), draw());
const ids = () => allPhotos(S.doc!).map((l) => l.id);

function swap(shotId: string) {
  const l = layerOf(S.sel!);
  if (l.shotId === shotId) return;
  const doc = swapShot(S.doc!, l.id, shotId);
  const u = unitsOf(doc).find((x) => x.some((p) => photosOf(p).some((y) => y.id === l.id)))!;
  // 足りなかった写真が入ったら、書き出す組に戻す
  const off = new Set(S.off);
  if (!l.shotId && !lacks(u).length) off.delete(u[0].id);
  commit(doc, off);
  draw();
}

function bind(root: HTMLElement) {
  on(root, '[data-go="types"]', openTypes);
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
  on(root, '[data-manual]', () => void startManual({ from: 'doc', doc: S.doc! }, openPhotos));
  on(root, '[data-astype]', () => {
    const t = typeFromLayout(S.doc!, S.doc!.pages[0].id, { name: `${S.type!.name}の写し`, clinics: S.type!.clinics });
    if (t) openEditType({ init: { ...t, use: placeOf(S.type!).where }, back: openPhotos });
  });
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
  change('[data-angle]', (v) => (rebuild({ angles: [v as Angle] }), draw()));
  change('[data-part]', (v) => (rebuild({ part: v as Part, angles: undefined }), draw()));
  change('[data-after]', (v) => {
    const i = Number(v);
    rebuild({ after: i, afterLabel: S.rounds[i].label, word: undefined });
    const at = S.hi;
    draw();
    toast(`${roundShort(S.rounds[i])}の写真に変えました`, { undo: () => S.hi === at && step(-1) && host.screen() === 'as-photos' && draw() });
  });
  change('[data-word]', (v) => {
    S.o = { ...S.o, word: v.trim() || undefined }; // 空にすると、院の言葉づかいに戻る
    const all = allPhotos(S.doc!).filter((l) => l.role !== 'before' && l.label);
    let d = S.doc!;
    for (const l of all) d = updateLayers(d, l.id, { label: { ...l.label!, text: textFor(l.role) } });
    commit(d);
    draw();
  });
  change('[data-pos]', (v) => edit([S.sel!], { label: { ...layerOf(S.sel!).label!, pos: v as PhotoLabel['pos'] } }));
  root.querySelectorAll<HTMLElement>('.m-switch').forEach((s) =>
    bindSwitch(s, (v) => {
      if (s.id === 'bl') edit(ids(), { blurEyes: v });
      if (s.id === 'bg') edit(ids(), { blackBg: v ? S.type!.blackBg || 100 : 0 });
      if (s.id === 'lb1') edit([S.sel!], { label: v ? labelFor(layerOf(S.sel!).role) : null });
      if (s.id === 'lb') {
        let d = S.doc!;
        for (const l of allPhotos(d)) d = updateLayers(d, l.id, { label: v ? (l.label ?? labelFor(l.role)) : null });
        commit(d);
        draw();
      }
      host.app.querySelector<HTMLElement>(`#${s.id}`)?.focus({ preventScroll: true });
    }),
  );
}
function select(id: string | null) {
  S.sel = S.sel === id ? null : id;
  if (innerWidth <= 800) sheetOpen = !!S.sel;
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
  const o = overlay(`${side(l)}の ${all.length} 枚`, `<div class="ov-b"><div class="ov-all">${all.map((s) => `<button data-id="${s.id}" class="${s.id === l.shotId ? 'on' : ''}">${put(thumbOf(s, 280, 374))}<span>${shotLabel(s)}</span></button>`).join('')}</div></div>`);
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
    sub: `${S.type!.name}・${S.type!.w}×${S.type!.h}`,
    angle: l.angleHint ?? 'front',
    cells,
    labels: pair.map((x) => textFor(x.role)),
    cols: stacked ? 1 : pair.length,
    rows: stacked ? 2 : 1,
    CW: w,
    CH: h,
    rule,
    part: l.part,
    blurOn: pair.some((x) => x.blurEyes),
    colorMatch: color,
    blurSize: 1,
    opts: (label) => ({ blurOn: l.blurEyes, blurStrength: 6, blurSize: 1, blackBg: l.blackBg > 0, colorMatch: color, labels: false, afterLabel: label }),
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
