/** 患者・撮影回：読み込む回を選ぶ。作成済みの画像も見せる（作り直す前に、もうあるかどうかが分かるように） */
import * as dbx from '../dropbox';
import { icon } from '../icons';
import * as MS from '../master';
import * as PF from '../profile';
import { pop, skeleton, toast } from '../ui/motion';
import { giveFiles } from './files';
import { startManual } from './manual-bridge';
import { bar, bindLoad, esc, loadLine, num, on, overlay, stepLoad, view } from './parts';
import { openPhotos } from './photos';
import { dropPost, findMade, keepShared, loadPost, openWork, readMade, type PostWork } from './drafts';
import { postNow } from './post';
import { workFor, workTitle, type ManualWork } from './works';
import { postOpen } from './post-key';
import { setTalk } from './propose';
import { clearQuery, showTop } from './top';
import { openTypes, refreshTypes } from './types';
import { applyWork, clinicName, dropWork, hasPhotos, host, loading, loadSessions, loadTypes, loadWork, reset, retry, roundWord, S, setEntry, useRoot } from './state';

export type Dest = 'types' | 'manual' | 'post';
const word = (s: dbx.Session) => roundWord(host.roundLabel(s.name, dbx.isBefore(s)));
const ymd = (d: string) => {
  const [y, m, dd] = d.split('-').map(Number);
  return `${y === new Date().getFullYear() ? '' : `${y}/`}${m}/${dd}`;
};
/** 作成済みの回の名前（フォルダ名）を、画面の言葉に */
const madeRound = (r: string) => r.split('・').map((n) => roundWord(host.roundLabel(n, /^before$/i.test(n)))).join('・');

let dest: Dest = 'types';
/** いま開いている患者の、撮影回と作成済み（戻ってきたときに読み直さない） */
let cur: { path: string; list: dbx.Session[]; made: dbx.Created[] | null; on: Set<number> } | null = null;

/** 写真の流れの中から戻る（端末の写真から作っているときは、その画面へ） */
export const backToPatient = () => (S.patient ? void openPatient(S.patient, dest) : host.go.local());

const clinicOf = (p: dbx.Patient) => {
  const n = dbx.clinicLabel(p.clinic);
  return PF.clinics.find((c) => n && (c.name.startsWith(n) || (n === '心斎橋' && c.id === 'osaka')))?.id ?? '';
};
/** resume に作品を渡すと、その作品の続きを開く（③） */
export async function openPatient(p: dbx.Patient, to: Dest = 'types', resume: boolean | ManualWork = false) {
  dest = to;
  useRoot();
  // 院は、患者のフォルダの院に合わせる（写真の画面で変えられる）
  if (to === 'types') setEntry({ clinicId: clinicOf(p) });
  if (S.patient?.path !== p.path || !hasPhotos()) reset(p, []);
  if (cur?.path === p.path) draw(p);
  else {
    cur = null;
    view('as-patient', () => `${bar('patient', 'top')}<main class="main"><div><h1>術前と術後を選ぶ</h1></div>${skeleton(4, 56)}</main>`);
    bindBack();
    let list: dbx.Session[];
    try {
      list = await dbx.sessions(p);
    } catch (e) {
      if (S.patient !== p || host.screen() !== 'as-patient') return;
      const root = view('as-patient', () => `${bar('patient', 'top')}<main class="main"><p class="alert">${icon('warn', 18)}<span>${esc(String((e as Error).message ?? e))}</span></p><div><button class="sub" data-again>もう一度</button></div></main>`);
      bindBack();
      on(root, '[data-again]', () => void openPatient(p, to, resume));
      return;
    }
    if (S.patient !== p || host.screen() !== 'as-patient') return;
    const sel = new Set<number>();
    const b = list.findIndex(dbx.isBefore);
    if (b >= 0) sel.add(b);
    const last = list.map((s, i) => ({ s, i })).filter((x) => !dbx.isBefore(x.s)).pop();
    if (last) sel.add(last.i);
    cur = { path: p.path, list, made: null, on: sel };
    draw(p);
    void dbx.listCreated(p).then((m) => {
      if (cur?.path !== p.path) return;
      cur.made = m;
      if (host.screen() === 'as-patient') draw(p);
    });
  }
  if (resume) void resumeWork(p, resume === true ? undefined : resume);
}

const bindBack = () => on(host.app, '[data-go="top"]', () => showTop());

function draw(p: dbx.Patient) {
  const { list, made, on: sel } = cur!;
  const picked = [...sel].sort((a, b) => a - b).map((i) => list[i]);
  const n = picked.reduce((v, s) => v + s.files.length, 0);
  const b = picked.some(dbx.isBefore), a = picked.some((s) => !dbx.isBefore(s));
  // ③ は 1 枚だけでも使えるので、術前・術後の両方がなくてもよい
  const need = dest === 'manual' ? (picked.length ? '' : '撮影回を選んでください') : !b && !a ? '術前と術後を選んでください' : !b ? '術前を選んでください' : !a ? '術後を選んでください' : '';
  const same = hasPhotos() && !S.load && picked.map((s) => s.name).join('\n') === S.sessions.join('\n');
  const tw = dest === 'types' ? loadWork(p.path) : null, pw = dest === 'post' ? loadPost(p.path) : null, mw = dest === 'manual' ? workFor(p.path) : null;
  const w = tw ?? pw ?? mw;
  const wOk = w?.sessions.every((s) => list.some((x) => x.name === s));
  const busy = loading();
  const root = view('as-patient', () => `${bar('patient', 'top')}<div class="two"><main class="main">
      <div><h1>${dest === 'manual' ? '使う写真の撮影回を選ぶ' : '術前と術後を選ぶ'}</h1><small>${esc([p.procedures.replace(/_/g, '・'), p.doctor, dest === 'types' ? clinicName() : dbx.clinicLabel(p.clinic)].filter(Boolean).join('・'))}</small></div>
      ${w ? `<div class="cont" style="gap:8px"><div class="hd" style="align-items:center"><span><b>前回の続き</b><small style="display:block">${host.dateLabel(w.at)}・${esc(tw ? tw.type.name : mw ? workTitle(mw.doc) : '途中の投稿')}・${esc(w.sessions.map((s) => madeRound(s)).join('・'))}</small></span>
        ${wOk ? `<span style="display:flex;gap:16px">${mw ? '' : '<button class="ln s" data-fresh>最初から</button>'}<button class="sub" data-resume ${busy ? 'disabled' : ''}>続きから</button></span>` : ''}</div>${wOk ? '' : '<small class="warn">前回の撮影回のフォルダが見つからないため、続きから開けません</small>'}</div>` : ''}
      ${list.length ? `<div class="rows">${list
        .map((s, i) => {
          const mine = (made ?? []).filter((c) => dbx.createdOf(c, dbx.isBefore(s) ? 'Before' : s.name));
          return `<button class="ses ${sel.has(i) ? 'on' : ''}" data-ses="${i}" aria-pressed="${sel.has(i)}" ${busy ? 'disabled' : ''}><span class="tick">${icon('check', 14)}</span><b>${esc(word(s))}</b><small>${num(s.files.length)} 枚</small><span>${mine.length ? `<small>作成済み ${ymd(mine[0].date)}${mine.length > 1 ? ` ほか ${mine.length - 1} 件` : ''}</small>` : ''}</span></button>`;
        })
        .join('')}</div>${dest === 'types' ? '<small>術後を 2 回分以上選ぶと、写真の画面で切り替えられます</small>' : dest === 'post' ? '<small>術後を 2 回分以上選ぶと、新しいほうを入れます。カスタムの画面で入れ替えられます</small>' : ''}` : '<span>写真がありません</span>'}
    </main><aside class="side"><h3>この患者の作成済み</h3>
      ${!made ? skeleton(2, 72) : made.length ? made.slice(0, 6).map((c, i) => `<button class="made" data-made="${i}"><span class="ims"><span class="m-skel" style="width:56px;height:72px"></span></span><span>${esc(c.what)}<small style="display:block">${esc(madeRound(c.round))}・${ymd(c.date)}・${c.count} 枚</small></span></button>`).join('') + `<small>押すと大きく表示し、そのままダウンロードできます${made.length > 6 ? `。ほかに ${made.length - 6} 件あります` : ''}</small>` : '<small>まだありません。書き出すと、ここに並びます</small>'}
      <div class="end">${dest !== 'types' || !busy ? loadLine() : ''}${need && list.length ? `<small class="warn">${need}</small>` : ''}<button class="go" data-load ${need || busy ? 'disabled' : ''}>${same ? (dest === 'manual' ? '手動で組む' : dest === 'post' ? '投稿を作る' : '型を選ぶ') : `${picked.length} 回分（${n} 枚）を読み込む`}</button></div></aside></div>`);
  bindBack();
  bindLoad(root);
  on(root, '[data-ses]', (x) => {
    const i = Number(x.dataset.ses);
    sel.has(i) ? sel.delete(i) : sel.add(i);
    draw(p);
    pop(host.app.querySelector(`[data-ses="${i}"] .tick`)!);
    host.app.querySelector<HTMLElement>(`[data-ses="${i}"]`)?.focus({ preventScroll: true });
  });
  on(root, '[data-load]', () => (same ? next(p) : void load(p, picked)));
  on(root, '[data-stop]', () => cancelLoad());
  on(root, '[data-retry]', () => void again());
  on(root, '[data-resume]', () => resumeWork(p));
  on(root, '[data-fresh]', () => {
    if (!pw) return dropWork(p.path), draw(p);
    if (!confirm('途中の投稿を消して、最初から作りますか？\n消すと元に戻せません。')) return;
    dropPost(p.path);
    setTalk(null);
    draw(p);
  });
  on(root, '[data-made]', (x) => void showMade(made![Number(x.dataset.made)]));
  void fillMade(root, made ?? []);
}

const next = (p: dbx.Patient) => {
  if (dest === 'types') return openTypes();
  if (dest === 'post') {
    if (loadPost(p.path) && !confirm('この患者には、途中の投稿があります。\n新しく作ると、直したときに途中の投稿と置き換わります。\n\n新しく作りますか？')) return draw(p);
    setTalk(null);
  }
  if (dest === 'post') return void startManual({ from: 'doc', doc: postNow() }, () => void openPatient(p, 'post'));
  void startManual({ from: 'template' }, () => void openPatient(p, 'manual'));
};

/** 押すとすぐ写真の画面へ進み、読み込みは裏で続ける */
async function load(p: dbx.Patient, sel: dbx.Session[]) {
  clearQuery();
  const job = loadSessions(p, sel, stepLoad);
  host.pushRecent(p);
  const words = MS.loadMaster();
  if (dest === 'types') openTypes();
  else draw(p);
  if (!(await job)) return;
  // 術式・価格・リスクを入れるので、術式マスタも待つ（読めなくても先へ進む）
  if (dest !== 'types') await words.catch(() => null);
  afterLoad();
}
function afterLoad() {
  if (S.load?.failed.length && !hasPhotos() && S.load.error) toast(S.load.error, { error: true, ms: 5000 });
  if (dest === 'types') return refreshTypes();
  if (host.screen() !== 'as-patient' || !S.patient) return;
  if (S.load) draw(S.patient);
  else next(S.patient);
}
/** 読み込めなかった写真だけ、もう一度 */
export async function again() {
  const job = retry(stepLoad);
  if (host.screen() === 'as-patient' && S.patient) draw(S.patient);
  else refreshTypes();
  if (await job) afterLoad();
}
/** 読み込みを取り消して、撮影回を選ぶ画面に戻る */
export function cancelLoad() {
  const p = S.patient;
  reset(p, []);
  toast('読み込みを取り消しました');
  if (p) void openPatient(p, dest);
}

/** 途中の投稿・作った投稿を、写真を読み直して開く */
async function resumePost(p: dbx.Patient, w: PostWork | ManualWork, images?: Record<string, string>) {
  const sel = w.sessions.map((n) => cur?.list.find((s) => s.name === n));
  if (!sel.every((s): s is dbx.Session => !!s)) return toast('使っていた撮影回のフォルダが見つからないため、開けません', { error: true, ms: 5000 });
  cur!.on = new Set(sel.map((s) => cur!.list.indexOf(s)));
  clearQuery();
  if (!hasPhotos() || S.load || S.sessions.join('\n') !== w.sessions.join('\n')) {
    const job = loadSessions(p, sel, stepLoad);
    host.pushRecent(p);
    const words = MS.loadMaster();
    draw(p);
    if (!(await job)) return;
    await words.catch(() => null);
    if (S.load?.failed.length && !hasPhotos() && S.load.error) return toast(S.load.error, { error: true, ms: 5000 }), draw(p);
  }
  if (host.screen() !== 'as-patient' || S.patient?.path !== p.path) return;
  const o = openWork(w);
  const id = 'id' in w ? w.id : undefined;
  if (!id) setTalk(o.talk);
  await startManual({ from: 'doc', doc: o.doc, images }, () => void openPatient(p, id ? 'manual' : 'post'), { id });
  if (o.miss) toast(`見つからない写真が ${o.miss} 枚ありました。その枠は選び直してください`, { ms: 6000 });
}

async function resumeWork(p: dbx.Patient, m?: ManualWork) {
  if (dest === 'manual') {
    const d = m ?? workFor(p.path);
    return void (d && (await resumePost(p, d)));
  }
  if (dest === 'post') {
    const d = loadPost(p.path);
    return void (d && (await resumePost(p, d)));
  }
  const w = loadWork(p.path);
  const sel = w?.sessions.map((n) => cur?.list.find((s) => s.name === n));
  if (!w || !sel?.every((s): s is dbx.Session => !!s)) return;
  if (w.clinicId) setEntry({ clinicId: w.clinicId });
  cur!.on = new Set(sel.map((s) => cur!.list.indexOf(s)));
  clearQuery();
  const job = loadSessions(p, sel, stepLoad);
  host.pushRecent(p);
  void MS.loadMaster();
  await Promise.all([openPhotos(), loadTypes().catch(() => {})]);
  if (!(await job)) return;
  const miss = applyWork(w);
  if (host.screen() === 'as-photos') openPhotos();
  if (miss) toast(`見つからない写真が ${miss} 枚ありました。その分は選び直してください`, { ms: 6000 });
}

/* ---------- 作成済みの絵 ---------- */
const IMG = /\.(jpe?g|png)$/i;
const files = new Map<string, Promise<dbx.Entry[]>>();
const filesOf = (c: dbx.Created) => {
  let f = files.get(c.path);
  if (!f) {
    f = dbx.listFolder(c.path).then((l) => l.filter((e) => e.tag === 'file' && IMG.test(e.name)).sort((a, b) => a.name.localeCompare(b.name)));
    f.catch(() => files.delete(c.path));
    files.set(c.path, f);
  }
  return f;
};
const small = new Map<string, HTMLCanvasElement>();
async function fillMade(root: HTMLElement, made: dbx.Created[]) {
  const show = (b: Element, list: dbx.Entry[]) => {
    const c = list.map((e) => small.get(e.path)).filter((x): x is HTMLCanvasElement => !!x);
    // 同じ canvas は 1 か所にしか置けないので、描き直した画面へは移すだけでよい
    if (c.length) b.querySelector('.ims')!.replaceChildren(...c);
  };
  for (const [i, c] of made.slice(0, 6).entries()) {
    const b = root.querySelector(`[data-made="${i}"]`);
    if (!b) return;
    try {
      const list = (await filesOf(c)).slice(0, 2);
      const need = list.filter((e) => !small.has(e.path));
      if (need.length)
        for (const [k, f] of (await dbx.thumbnails(need.map((e) => e.path))).entries()) if (f) small.set(need[k].path, await host.loadPhoto(f, 200));
      if (!root.isConnected) return;
      show(b, list);
    } catch (e) {
      console.error(e);
    }
  }
}
async function showMade(c: dbx.Created) {
  const p = S.patient;
  const o = overlay(`${c.what}・${madeRound(c.round)}・${ymd(c.date)}`, `<div class="ov-b">${skeleton(1, 320)}</div>${postOpen() ? '<div class="ov-fix" hidden><button class="go" data-fixup>この投稿を直す</button></div>' : ''}`, `<button class="ln" data-dl disabled style="padding-right:8px">${icon('share', 18)}ダウンロード</button>`);
  const fx = o.el.querySelector<HTMLButtonElement>('[data-fixup]');
  // 編集データがある投稿（守屋先生モードで作って Dropbox に保存したもの）だけ、直せる
  if (fx && p)
    void findMade(c.path).then((at) => {
      if (!at) return;
      fx.parentElement!.hidden = false;
      fx.onclick = async () => {
        if (loadPost(p.path) && !confirm('この患者には、途中の投稿があります。\nこちらを直すと、途中の投稿と置き換わります。\n\nこの投稿を直しますか？')) return;
        fx.disabled = true;
        try {
          const m = await readMade(at);
          await keepShared(m.images).catch((e) => console.error(e));
          if (S.patient?.path !== p.path || !fx.isConnected) return;
          o.close();
          setEntry({ mode: 'post' });
          dest = 'post';
          await resumePost(p, m, m.images);
        } catch (e) {
          console.error(e);
          fx.disabled = false;
          toast(`開けませんでした。${String((e as Error).message ?? e)}`, { error: true, ms: 5000 });
        }
      };
    }, (e) => console.error(e));
  try {
    const got = await Promise.all((await filesOf(c)).map((e) => dbx.download(e.path)));
    const pics = await Promise.all(got.map((f) => host.loadPhoto(f, 1600)));
    const box = document.createElement('div');
    box.className = 'ov-big';
    box.append(...pics);
    o.el.querySelector('.ov-b')!.replaceChildren(box);
    const dl = o.el.querySelector<HTMLButtonElement>('[data-dl]')!;
    dl.disabled = false;
    dl.onclick = () => void giveFiles(got).catch((e) => (e as Error).name !== 'AbortError' && toast('ダウンロードできませんでした。もう一度押してください', { error: true }));
  } catch (e) {
    console.error(e);
    o.el.querySelector('.ov-b')!.innerHTML = `<span class="warn">${esc(`開けませんでした。${String((e as Error).message ?? e)}`)}</span>`;
  }
}
/** 書き出して作成済みが増えたとき、次に開いたら読み直す */
export const forgetMade = (p: dbx.Patient) => {
  if (cur?.path === p.path) void dbx.listCreated(p).then((m) => cur?.path === p.path && (cur.made = m));
};
