/** 院のテンプレ：写真の画面の上に並べ、押すとその形で作る。最後に書き出した形を院ごとに覚え、次もその形で始める */
import type { CaseType } from '../doc/types';
import { toast } from '../ui/motion';
import { openPhotos } from './photos';
import { allPhotos, commit, entry, fillIn, hasPhotos, host, loading, loadTypes, S, start, store } from './state';

const KEY = 'aligne-simple-last-v1';
const lasts = (): Record<string, CaseType> => {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
};
export function rememberType(t: CaseType) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...lasts(), [entry.clinicId]: t }));
  } catch {
    /* 覚えられなくても動く */
  }
}
export const templates = () => store.list(entry.clinicId || undefined);
function firstType(): CaseType {
  const list = templates(), t = lasts()[entry.clinicId];
  // 前に使ったテンプレが消されていたら、院の先頭のテンプレにする
  const found = t && (list.find((x) => x.id === t.id) ?? (t.id === 'now' && t.slots?.length ? t : null));
  return found || list[0];
}

let asked = '';
/** 写真の画面を開く。作品がまだなければ、前回の形（なければ院の先頭のテンプレ）で作る */
export function openTypes() {
  if (!loading() && !S.doc && hasPhotos()) start(firstType());
  openPhotos();
  // ほかの Mac・iPad で作ったテンプレが出るように、開くたびに読み直す
  const before = JSON.stringify(templates());
  loadTypes()
    .then(() => host.screen() === 'as-photos' && S.doc && !loading() && JSON.stringify(templates()) !== before && openPhotos())
    .catch((e) => {
      console.error(e);
      if (asked !== String(e)) toast('自分で作ったテンプレを読み込めませんでした。初めからのテンプレだけを出しています', { error: true, ms: 5000 });
      asked = String(e);
    });
}
/** 読み込みが終わった（または、もう一度が始まった）とき */
export function refreshTypes() {
  if (host.screen() !== 'as-photos') return;
  if (!loading() && hasPhotos()) {
    if (!S.doc) start(firstType());
    // 読み込めなかった写真があとから入ったとき。手で直した分と取り消しの履歴は残す
    else if (allPhotos(S.doc).some((l) => !l.shotId)) fillIn();
  }
  openPhotos();
}
/** テンプレを押したとき。取り消しで前の形に戻れるように、履歴は残す */
export function choose(t: CaseType) {
  const hist = S.hist.slice(0, S.hi + 1);
  start(t);
  S.hist = hist;
  S.hi = hist.length - 1;
  commit(S.doc!);
}
