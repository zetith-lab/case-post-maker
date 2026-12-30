/** 型の並べ替え・隠す・直す・消す（院ごと） */
import type { CaseType } from '../doc/types';
import { icon } from '../icons';
import * as PF from '../profile';
import { skeleton, toast } from '../ui/motion';
import { copyOf, openEditType } from './edittype';
import { esc, how, num, on, placeOf, plainBar, shape, typePic, view } from './parts';
import { showTop } from './top';
import { openTypes } from './types';
import { clinicName, entry, host, loadTypes, store } from './state';

let from: 'top' | 'types' = 'types';
const clinic = () => entry.clinicId || PF.activeClinic().id;
let drag = '';
let ready = true;

export function openManage(back: 'top' | 'types') {
  from = back;
  // 読み直す前に並べ替えると、ほかの端末の変更とぶつかる。読み終わるまでは骨組みだけ出す
  ready = false;
  draw();
  loadTypes()
    .catch((e) => {
      console.error(e);
      toast('自分で作ったテンプレを読み込めませんでした。初めからのテンプレだけを出しています', { error: true, ms: 5000 });
    })
    .finally(() => {
      ready = true;
      if (host.screen() === 'as-manage') draw();
    });
}
const reopen = () => openManage(from);

function draw() {
  const id = clinic();
  const list = ready ? store.list(id, { includeHidden: true }) : [];
  const shown = list.filter((t) => !t.hidden);
  const row = (t: CaseType) => {
    const i = shown.indexOf(t);
    return `<div class="mrow ${t.hidden ? 'hid' : ''}" data-row="${t.id}" ${t.hidden ? '' : 'draggable="true"'}>${num(i >= 0 ? i + 1 : '')}${typePic(t, 80, 92)}<span><b style="${i >= 0 && i < 3 ? '' : 'font-weight:400'}">${esc(t.name)}</b><small style="display:block">${placeOf(t).where}。${placeOf(t).use}</small><small>${how(t)}・${shape(t)}${t.builtin ? '' : `・${t.clinics.length ? 'この院で作った型' : '全院に出す型'}`}${t.hidden ? '・隠しています' : ''}</small></span>
      <span class="ch">${t.builtin ? `<button data-copy="${t.id}">写しを作る</button>` : `<button data-edit="${t.id}">直す</button><button data-del="${t.id}">消す</button>`}<button data-hide="${t.id}">${t.hidden ? '出す' : '隠す'}</button>
        <button data-up="${t.id}" aria-label="${esc(t.name)}を上へ" ${i <= 0 ? 'disabled' : ''}>${icon('up', 18)}</button><button data-down="${t.id}" aria-label="${esc(t.name)}を下へ" ${i < 0 || i === shown.length - 1 ? 'disabled' : ''}>${icon('down', 18)}</button></span></div>`;
  };
  const root = view('as-manage', () => `${plainBar(`${clinicName(id)}のテンプレ`, 'back', { right: `<button class="ln" data-new style="padding-right:8px">${icon('plus', 18)}テンプレを作る</button>` })}
    <main class="main" style="max-width:960px;width:100%;margin:0 auto;gap:8px"><small>上から順に、写真の画面に並びます。初めから入っているテンプレは消せません（隠せます）。並びは院ごと、隠すのは全院に効きます</small>
    <div>${ready ? list.map(row).join('') : skeleton(6, 80)}</div>${ready && store.file.order[id] ? '<div><button class="ln s" data-reset>初めの並びに戻す</button></div>' : ''}</main>`);
  on(root, '[data-go="back"]', () => (from === 'top' ? showTop() : openTypes()));
  on(root, '[data-new]', () => openEditType({ back: reopen }));
  on(root, '[data-edit]', (b) => openEditType({ t: store.find(b.dataset.edit!), back: reopen }));
  on(root, '[data-copy]', (b) => openEditType({ init: copyOf(store.find(b.dataset.copy!)!), back: reopen }));
  on(root, '[data-hide]', (b) => {
    const t = list.find((x) => x.id === b.dataset.hide)!;
    void save(() => store.setHidden(t.id, !t.hidden), t.hidden ? `「${t.name}」を出しました` : `「${t.name}」を隠しました`, () => store.setHidden(t.id, !!t.hidden));
  });
  on(root, '[data-up]', (b) => move(b.dataset.up!, -1, '[data-up]'));
  on(root, '[data-down]', (b) => move(b.dataset.down!, 1, '[data-down]'));
  on(root, '[data-reset]', () => void save(() => store.resetOrder(id), '初めの並びに戻しました'));
  on(root, '[data-del]', (b) => {
    const t = store.find(b.dataset.del!)!;
    const others = t.clinics.length ? t.clinics.filter((c) => c !== id) : PF.clinics.map((c) => c.id).filter((c) => c !== id);
    if (!confirm(`「${t.name}」を消しますか？元に戻せません。${others.length ? `\n${others.map((c) => clinicName(c) || c).join('・')}でも使えなくなります。` : ''}\nこのテンプレで作った画像は残ります。`)) return;
    void save(() => store.remove(t.id), `「${t.name}」を消しました`);
  });
  const move = (t: string, n: number, focus: string) => {
    const i = shown.findIndex((x) => x.id === t);
    void save(() => store.move(id, t, i + n)).then(() => host.app.querySelector<HTMLElement>(`${focus.slice(0, -1)}="${t}"]`)?.focus({ preventScroll: true }));
  };
  root.querySelectorAll<HTMLElement>('.mrow[draggable]').forEach((r) => {
    r.ondragstart = (e) => {
      drag = r.dataset.row!;
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('text/plain', '');
    };
    r.ondragover = (e) => {
      if (!drag || drag === r.dataset.row) return;
      e.preventDefault();
      r.classList.add('over');
    };
    r.ondragleave = () => r.classList.remove('over');
    r.ondragend = () => (drag = '');
    r.ondrop = (e) => {
      e.preventDefault();
      const a = shown.findIndex((x) => x.id === drag), b = shown.findIndex((x) => x.id === r.dataset.row);
      const t = drag;
      drag = '';
      // 線は落とす行の上に出る。下へ動かすときは、抜けた分だけ 1 つ前になる
      if (a >= 0 && b >= 0) void save(() => store.move(id, t, a < b ? b - 1 : b));
    };
  });
}
/** 保存している間は、続けて押せないようにする（並びの保存が入れ違わないように） */
async function save(run: () => Promise<unknown>, done = '', undo?: () => Promise<unknown>) {
  const root = host.app.querySelector<HTMLElement>('.as');
  if (root) root.inert = true;
  try {
    await run();
    if (done) toast(done, undo ? { undo: () => void save(undo) } : {});
  } catch (e) {
    console.error(e);
    toast(`保存できませんでした。${String((e as Error).message ?? e)}`, { error: true, ms: 6000 });
  }
  if (host.screen() === 'as-manage') draw();
  else if (root) root.inert = false;
}
