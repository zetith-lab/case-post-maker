/** 型を選ぶ：この患者の写真を実際に入れた絵で見くらべる */
import { icon } from '../icons';
import type { CaseType } from '../doc/types';
import { toast } from '../ui/motion';
import { openEditType } from './edittype';
import { openManage } from './manage';
import { bar, bindLoad, esc, labelWord, lackText, loadLine, on, placeOf, shape, typePic, view } from './parts';
import { again, backToPatient, cancelLoad } from './patient';
import { openPhotos } from './photos';
import { clinicName, entry, hasPhotos, host, loading, loadTypes, make, roundShort, S, start, store } from './state';

/** 作品を作ったときの院と型。戻って同じ型を押したら、選んだ写真・調整を残したまま進む */
let madeFor = '';
/** 読み込み中に選んだ型（読み込みが終わったら作る） */
let pending: CaseType | null = null;
export const pendingType = () => pending;
let asked = '';

export function openTypes() {
  pending = null;
  draw();
  // ほかの Mac・iPad で作った型が出るように、開くたびに読み直す
  const before = JSON.stringify(store.list(entry.clinicId || undefined));
  loadTypes()
    .then(() => {
      if (host.screen() === 'as-types' && JSON.stringify(store.list(entry.clinicId || undefined)) !== before) draw();
    })
    .catch((e) => {
      console.error(e);
      if (asked !== String(e)) toast(`自分で作った型を読み込めませんでした。初めからの型だけを出しています`, { error: true, ms: 5000 });
      asked = String(e);
    });
}

/** 読み込みが終わった（または、もう一度が始まった）とき */
export function refreshTypes() {
  if (pending && !loading()) {
    if (hasPhotos()) {
      choose(pending);
      return;
    }
    pending = null;
    if (host.screen() === 'as-photos') return draw();
  }
  if (host.screen() === 'as-types') draw();
  if (host.screen() === 'as-photos') void openPhotos();
}

const keyOf = (t: CaseType) => `${entry.clinicId}/${JSON.stringify(t)}/${S.sessions.join()}`;
/** 続きから開いた作品も、同じ型に戻ったときはそのまま使う */
export const keepMade = () => {
  if (S.type) madeFor = keyOf(S.type);
};

export function choose(t: CaseType) {
  if (loading()) {
    pending = t;
    void openPhotos();
    return;
  }
  const key = keyOf(t);
  const show = !pending || host.screen() === 'as-photos';
  pending = null;
  if (!S.doc || key !== madeFor || S.type?.id !== t.id) start(t);
  madeFor = key;
  if (show) void openPhotos();
}

function draw() {
  const list = store.list(entry.clinicId || undefined);
  const wide = innerWidth > 1100;
  const busy = loading();
  const docs = new Map(list.map((t) => [t.id, make(t)]));
  const note = (t: CaseType) => {
    const l = busy ? [] : lackText(docs.get(t.id)!);
    return l.length ? `<small class="warn">${l[0]}${l.length > 1 ? ` ほか ${l.length - 1} 枚` : ''}</small>` : '';
  };
  const files = (t: CaseType) => `${t.arrangement === 'split' ? '前後を別々に' : '前後を並べて'} ${docs.get(t.id)!.pages.length} 枚`;
  const row = (t: CaseType) => `<button class="t2" data-type="${t.id}">${typePic(t, wide ? 136 : 112, wide ? 148 : 112)}<span><b>${esc(t.name)}</b><small>${placeOf(t).where}。${placeOf(t).use}</small><small>${files(t)}・${shape(t)}</small><small>${labelWord(t)}</small>${note(t)}</span></button>`;
  const rest = list.slice(3);
  const group = (split: boolean, title: string, sub: string) => {
    const l = rest.filter((t) => (t.arrangement === 'split') === split);
    return l.length ? `<section><h3>${title}</h3><small>${sub}</small>${l.map(row).join('')}</section>` : '';
  };
  const after = S.rounds[S.o.after];
  const root = view('as-types', () => `${bar('types', 'patient')}<main class="main" style="flex:1">
      <div class="hd"><h1>${clinicName() ? `${esc(clinicName())}でよく使う型` : 'よく使う型'}</h1><small>${busy || !hasPhotos() ? '' : `${S.patient ? 'この患者' : '選んだ写真'}の${after?.shots.length ? esc(roundShort(after)) : '術前'} を入れた絵です。ラベルは大きめに描いています`}</small></div>${loadLine()}
      <div class="t3">${list.slice(0, 3).map((t, i) => `<button class="t1 ${i ? '' : 'first'}" data-type="${t.id}">${typePic(t, wide ? 232 : 184, wide ? 148 : 118, placeOf(t), true)}
        <span class="tx"><b>${esc(t.name)}</b><span>${placeOf(t).use}</span><small>${files(t)}・${shape(t)}</small><small>${labelWord(t)}・<span class="num">${t.w}×${t.h}</span></small>${note(t)}</span>${i ? '' : '<span class="go">この型で作る</span>'}</button>`).join('')}</div>
      <div class="hd" style="align-items:center"><h3>${rest.length ? 'ほかの型' : ''}</h3><span style="display:flex;gap:24px"><button class="ln s" data-manage>${icon('sliders', 18)}並べ替え・隠す</button><button class="ln" data-new>${icon('plus', 18)}型を作る</button></span></div>
      <div class="groups">${group(true, '前後を別々の写真で出す', 'Canva の写真欄が、術前と術後で分かれているとき')}${group(false, '前後を並べて 1 枚で出す', 'Canva の写真欄が 1 つのとき')}</div></main>`);
  bindLoad(root);
  on(root, '[data-go="patient"]', backToPatient);
  on(root, '[data-type]', (b) => choose(list.find((t) => t.id === b.dataset.type)!));
  on(root, '[data-manage]', () => openManage('types'));
  on(root, '[data-new]', () => openEditType({ back: openTypes }));
  on(root, '[data-stop]', cancelLoad);
  on(root, '[data-retry]', () => void again());
}
