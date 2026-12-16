/** 型を作る・直す。右の絵は、いまの設定で実際に作ったもの */
import { ANGLES, ANGLE_LABEL, type Angle } from '../classify';
import { BUILTIN_PART, BUILTIN_PICK_ONE, SLOT_LAYOUT_LABEL, slotsFor, type SlotLayout } from '../doc/catalog';
import type { NewCaseType } from '../doc/typestore';
import type { CaseType } from '../doc/types';
import * as PF from '../profile';
import { PART_LABEL, type Part } from '../render';
import { bindSwitch, sendButton, shake, switchHtml, toast } from '../ui/motion';
import { esc, num, on, plainBar, placeFor, placeOf, typePic, USES, view } from './parts';
import { clinicName, entry, store, typesIn } from './state';

type Label = NonNullable<CaseType['label']>;
const LABELS: Record<'none' | 'bl' | 'tr' | 'box', [string, Label | null]> = {
  none: ['なし', null],
  bl: ['左下', { style: 'corner', pos: 'bl', size: 3.7, color: '#ffffff' }],
  tr: ['右上', { style: 'corner', pos: 'tr', size: 3.6, color: '#ffffff' }],
  box: ['箱入り', { style: 'box', pos: 'bl', size: 4.6, color: '#ffffff', bandColor: 'rgba(20,24,28,.72)' }],
};
const RATIOS = ['1:1', '4:5', '3:4', '2:3', '4:3', '2:1', '9:16'];
interface Form {
  id: string | null;
  name: string;
  use: string;
  layout: SlotLayout | 'keep';
  w: number;
  h: number;
  label: keyof typeof LABELS | 'keep';
  angles: Angle[];
  part: Part | '';
  blur: boolean;
  blackBg: number;
  clinics: string[];
}
interface Open {
  /** 直す型（自分で作った型） */
  t?: CaseType;
  /** 元にする型（写し。初めから入っている型・いまの作品から） */
  init?: NewCaseType;
  back: () => void;
}
let F: Form;
let from: NewCaseType | null = null;
let back = () => {};
const clinic = () => entry.clinicId || PF.activeClinic().id;

export function openEditType(o: Open) {
  back = o.back;
  const t = o.t ?? o.init;
  from = t ?? null;
  if (!t) F = { id: null, name: '', use: 'フィード', layout: 'split', w: 424, h: 565, label: 'none', angles: ['profileL'], part: '', blur: false, blackBg: 100, clinics: [clinic()] };
  else {
    const s = slotsFor('pair', t.w, t.h), st = slotsFor('stack', t.w, t.h), sp = slotsFor('split', t.w, t.h);
    const box = (x: CaseType['slots']) => JSON.stringify(x.map((y) => [y.x, y.y, y.w, y.h, y.role]));
    const same = ([['pair', s], ['stack', st], ['split', sp]] as const).find(([, x]) => x.arrangement === t.arrangement && box(x.slots) === box(t.slots));
    const lb = t.label;
    F = {
      id: o.t?.id ?? null,
      name: t.name,
      use: t.use && (USES as readonly string[]).includes(t.use) ? t.use : 'フィード',
      layout: same?.[0] ?? 'keep',
      w: t.w,
      h: t.h,
      label: !lb ? 'none' : lb.style === 'box' ? 'box' : lb.style === 'corner' && (lb.pos === 'bl' || lb.pos === 'tr') ? lb.pos : 'keep',
      angles: t.angles,
      part: t.slots[0]?.part ?? '',
      blur: t.blurEyes,
      blackBg: t.blackBg,
      clinics: t.clinics,
    };
  }
  draw();
}
/** 初めから入っている型の写し（型のデータに入らない決まりも写す） */
export function copyOf(t: CaseType): NewCaseType {
  const { id, builtin: _b, hidden: _h, ...rest } = t;
  const part = BUILTIN_PART[id];
  return {
    ...rest,
    name: `${t.name}の写し`,
    use: placeOf(t).where,
    angles: BUILTIN_PICK_ONE[id] ? [BUILTIN_PICK_ONE[id][0]] : t.angles,
    slots: t.slots.map((s) => ({ ...s, ...(part && s.part === undefined ? { part } : {}) })),
    clinics: [clinic()],
  };
}

/** Canva の写真欄は小さいことが多いので、縦横比のまま長い辺を 1080 まで大きくして書き出す */
const outSize = () => {
  const k = Math.max(1, 1080 / Math.max(F.w, F.h));
  return { w: Math.round(F.w * k), h: Math.round(F.h * k), k };
};
function build(): NewCaseType {
  const { w, h } = outSize();
  const base = F.layout === 'keep' && from
    ? { arrangement: from.arrangement, slots: from.slots.map((s) => ({ ...s, x: Math.round((s.x * w) / from!.w), y: Math.round((s.y * h) / from!.h), w: Math.round((s.w * w) / from!.w), h: Math.round((s.h * h) / from!.h) })) }
    : slotsFor(F.layout as SlotLayout, w, h);
  const slots = base.slots.map(({ part: _old, ...s }) => ({ ...s, ...(F.part ? { part: F.part } : {}) }));
  const was = from?.label;
  const pick = F.label === 'keep' ? (was ?? null) : LABELS[F.label][1];
  // 同じ置き方なら、元の大きさ・色を残す
  const label = pick && was && was.style === pick.style && (was.style === 'box' || was.pos === pick.pos) ? was : pick;
  return { name: F.name.trim() || '名前のない型', arrangement: base.arrangement, w, h, slots, label, blurEyes: F.blur, blackBg: F.blackBg, angles: F.angles, clinics: F.clinics, use: F.use, ...(from?.note ? { note: from.note } : {}) };
}

function draw() {
  const { w, h, k } = outSize();
  const t: CaseType = { ...build(), id: 'draft', builtin: false };
  const split = t.arrangement === 'split';
  const pages = split ? F.angles.length * 2 : F.angles.length;
  const ch = (key: string, list: [string, string, boolean][]) => `<div class="ch">${list.map(([v, l, sel]) => `<button data-f="${key}" data-v="${esc(v)}" aria-pressed="${sel}" class="${sel ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const layouts: [string, string, boolean][] = (['split', 'pair', 'stack'] as SlotLayout[]).map((l) => [l, `<i class="lay ${l}"><i></i><i></i></i>${SLOT_LAYOUT_LABEL[l]}`, F.layout === l]);
  if (from && F.layout === 'keep') layouts.unshift(['keep', 'いまの組み方', true]);
  const labels: [string, string, boolean][] = (Object.keys(LABELS) as (keyof typeof LABELS)[]).map((l) => [l, LABELS[l][0], F.label === l]);
  if (F.label === 'keep') labels.unshift(['keep', 'いまの形', true]);
  const only = F.clinics.length === 1 && F.clinics[0] === clinic();
  const outs: [string, string, boolean][] = [['one', `${esc(clinicName(clinic()))}だけ`, only], ['all', '全院', !F.clinics.length]];
  if (!only && F.clinics.length) outs.unshift(['keep', F.clinics.map((c) => esc(clinicName(c) || c)).join('・'), true]);
  const root = view('as-edittype', () => `${plainBar(F.id ? '型を直す' : '型を作る', 'back', { x: true })}<div class="two"><main class="main" style="padding-top:8px"><div class="form2">
      <label class="fl"><span>名前</span><input type="text" data-name value="${esc(F.name)}" placeholder="例：新宿院 9 月のキャンペーン"></label>
      <div class="fl"><span>使う所</span>${ch('use', USES.map((u) => [u, u, F.use === u]))}</div>
      <div class="fl"><span>写真の組み方</span>${ch('layout', layouts)}</div>
      <div class="fl"><span>大きさ</span><div style="display:grid;gap:8px"><div class="ch"><label>幅 <input type="text" inputmode="numeric" data-n="w" value="${F.w}"></label><label>高さ <input type="text" inputmode="numeric" data-n="h" value="${F.h}"></label><small>Canva で写真欄を選び、「配置」に出る幅と高さ</small></div>
        ${ch('ratio', RATIOS.map((r) => { const [a, b] = r.split(':').map(Number); return [r, r, Math.abs(a / b - F.w / F.h) < 0.004]; }))}</div></div>
      <div class="fl"><span>ラベル</span>${ch('label', labels)}</div>
      <div class="fl"><span>提案する向き</span><div style="display:grid;gap:4px">${ch('angle', ANGLES.map((a) => { const i = F.angles.indexOf(a); return [a, `${i >= 0 ? `${num(i + 1)} ` : ''}${ANGLE_LABEL[a]}`, i >= 0]; }))}<small>押した順に並びます</small></div></div>
      <div class="fl"><span>寄る部位</span>${ch('part', [['', '顔全体', !F.part], ...(Object.keys(PART_LABEL) as Part[]).map((p): [string, string, boolean] => [p, PART_LABEL[p], F.part === p])])}</div>
      <div class="fl"><span>目元ぼかし</span><div class="ch" style="min-height:44px">${switchHtml('fb', F.blur, '目元ぼかし')}<small>初めからかけておく</small></div></div>
      <div class="fl"><span>出す院</span>${ch('clinics', outs)}</div></div></main>
    <aside class="side"><h3>この型の絵</h3><div>${typePic(t, 232, innerWidth > 1100 ? 164 : 126, placeFor(F.use, F.w, F.h, split), true)}</div>
      <div><div class="opt"><span>書き出す大きさ</span>${num(`${w}×${h}`)}</div><div class="opt"><span>枚数</span><span>${num(pages)} 枚</span></div></div>
      ${k > 1 ? '<small>写真欄が小さいので、縦横比はそのままで大きく書き出します</small>' : ''}
      <div class="end"><small>${typesIn()}</small><button class="go" data-savetype>${F.id ? '直した内容を保存' : '型を保存'}</button></div></aside></div>`);
  on(root, '[data-go="back"]', () => back());
  const name = root.querySelector<HTMLInputElement>('[data-name]')!;
  name.oninput = () => (F.name = name.value);
  root.querySelectorAll<HTMLInputElement>('[data-n]').forEach((i) => {
    i.onchange = () => {
      const v = Math.round(Number(i.value.normalize('NFKC').replace(/[^\d.]/g, '')));
      if (!(v >= 16 && v <= 8000)) {
        i.value = String(F[i.dataset.n as 'w' | 'h']);
        shake(i);
        return toast('大きさは 16〜8000 で入れてください', { error: true });
      }
      F[i.dataset.n as 'w' | 'h'] = v;
      draw();
    };
  });
  on(root, '[data-f]', (b) => {
    const v = b.dataset.v!;
    switch (b.dataset.f) {
      case 'use': F.use = v; break;
      case 'layout': F.layout = v as Form['layout']; break;
      case 'label': F.label = v as Form['label']; break;
      case 'part': F.part = v as Form['part']; break;
      case 'clinics': if (v !== 'keep') F.clinics = v === 'all' ? [] : [clinic()]; break;
      case 'ratio': {
        const [x, y] = v.split(':').map(Number);
        F.h = Math.round((F.w * y) / x);
        break;
      }
      case 'angle': {
        const a = v as Angle;
        if (!F.angles.includes(a)) F.angles = [...F.angles, a];
        else if (F.angles.length > 1) F.angles = F.angles.filter((z) => z !== a);
        else toast('向きは 1 つ以上選んでください');
      }
    }
    const at = `[data-f="${b.dataset.f}"][data-v="${v}"]`;
    draw();
    document.querySelector<HTMLElement>(`.as ${at}`)?.focus({ preventScroll: true });
  });
  bindSwitch(root.querySelector<HTMLElement>('#fb')!, (v) => (F.blur = v));
  on(root, '[data-savetype]', async (b) => {
    if (!F.name.trim()) {
      name.focus();
      shake(name);
      return toast('名前を入れてください', { error: true });
    }
    try {
      await sendButton<unknown>(b, () => (F.id ? store.update(F.id, build()) : store.create(build())));
      toast(`「${F.name.trim()}」を保存しました`);
      if (b.isConnected) back();
    } catch (e) {
      console.error(e);
      toast(`型を保存できませんでした。${String((e as Error).message ?? e)}`, { error: true, ms: 6000 });
    }
  });
}
