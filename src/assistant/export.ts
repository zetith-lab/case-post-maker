/** 書き出し：押すと、端末に渡す（Mac はダウンロード・iPad は共有シート）のと Dropbox の作成済みへの保存を続けて行う */
import { ANGLE_LABEL } from '../classify';
import { exportDoc, safeName } from '../doc/export';
import type { Doc, Page } from '../doc/types';
import * as dbx from '../dropbox';
import { icon } from '../icons';
import * as MS from '../master';
import { ring, shake, toast } from '../ui/motion';
import { canShare, fetchAhead, giveFiles, withFull } from './files';
import { startManual } from './manual-bridge';
import { bar, esc, num, on, overlay, pic, view } from './parts';
import { askSave, showFolder } from './save-choice';
import { backToPatient, forgetMade } from './patient';
import { openPhotos } from './photos';
import { showTop } from './top';
import { openTypes, rememberType } from './types';
import { allPhotos, clinicName, ctx, entry, host, lacks, photosOf, S, saveWork, setEntry, typeNow, unitsOf, untouched } from './state';

interface Out {
  doc: Doc;
  off: string;
  files: File[];
  /** 端末に渡し終えたか（共有シートを閉じたときは false のまま） */
  given: boolean;
  giving: boolean;
  shared: boolean;
  date: Date;
  saving: boolean;
  /** Dropbox に保存できた枚数 */
  saved: number;
  folder: string;
  error: string;
  relogin: boolean;
}
/** 最後に書き出したもの。作品を変えていなければ、戻ってきても結果を出す */
let out: Out | null = null;
let busy: { text: string; p: number; stop: AbortController } | null = null;
const offKey = () => [...S.off].sort().join();
const current = () => (out && out.doc === S.doc && out.off === offKey() ? out : null);
const shown = () => host.screen() === 'as-export';

/** 書き出すページと、その名前（01_正面_BEFORE）。組の名前・前後が分かるように付ける */
export function pagesOut(): { p: Page; name: string }[] {
  let n = 0;
  return unitsOf(S.doc!)
    .filter((u) => !S.off.has(u[0].id) && lacks(u).length < u.flatMap(photosOf).length)
    .flatMap((u) =>
      u.map((p) => {
        const ls = photosOf(p);
        const angle = [...new Set(ls.map((l) => ANGLE_LABEL[l.angleHint ?? 'front'].replace(/[（）]/g, '')))].join('・');
        return { p, name: safeName(`${String(++n).padStart(2, '0')}_${angle}${ls.length === 1 ? (ls[0].role === 'before' ? '_BEFORE' : `_AFTER${u.length > 2 ? u.indexOf(p) : ''}`) : ''}`) };
      }),
    );
}
/** 書き出しから外した組を除いた作品（カスタムへ渡す） */
const onlyUsed = (d: Doc): Doc => {
  const pages = unitsOf(d).filter((u) => !S.off.has(u[0].id)).flat();
  return pages.length ? { ...d, pages } : d;
};
/** 作成済みのフォルダに付ける撮影回。書き出す写真の術後の回（術後がなければ術前） */
const roundsNow = (): string[] => {
  const ids = new Set(pagesOut().flatMap((f) => photosOf(f.p).map((l) => l.shotId)));
  const rs = S.rounds.filter((r) => r.shots.some((s) => ids.has(s.id)));
  const after = rs.filter((r) => !r.isBefore);
  return (after.length ? after : rs).map((r) => r.name);
};
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const canSave = () => !!S.patient && S.sessions.length > 0 && dbx.isLoggedIn();

/** 透明な所があれば PNG、なければ JPEG */
const png = (d: Doc) => d.pages.some((p) => !p.bg);
export function openExport() {
  draw();
  if (!MS.master()) void MS.loadMaster().then(() => shown() && !busy && draw());
}

/* ---------- 術式名・リスク・費用 ---------- */
/** 選び直した術式（患者ごと。表に当たらなかった名前 → 正式名） */
const picks = new Map<string, Map<string, string>>();
const pickKey = () => S.patient?.path ?? '';
function procs(): { token: string; row: MS.MasterRow | null }[] {
  const mine = picks.get(pickKey());
  const byName = (n?: string) => MS.master()?.rows.find((r) => r.name === n) ?? null;
  const got = MS.matchProcedures(S.patient?.procedures ?? '').map((m) => ({ token: m.token, row: m.row ?? byName(mine?.get(m.token)) }));
  // 端末の写真から作っているときは、フォルダ名がないので表から選ぶ
  if (!got.length && mine?.has('')) got.push({ token: '', row: byName(mine.get('')) });
  return got;
}
function copyHtml(): string {
  if (!MS.master()) return `<small>${MS.masterError() ? esc(MS.masterError()) : '術式マスタを読み込み中です'}</small>`;
  const ps = procs();
  const rows = [...new Set(ps.map((x) => x.row).filter((r): r is MS.MasterRow => !!r))];
  const texts = copyTexts(rows);
  const none = ps.filter((x) => !x.row);
  return `${rows.length ? `<div class="copy">${texts.map(([k, v], i) => `<button data-copy="${i}" ${v ? '' : 'disabled'}><span><small style="display:block">${k}</small><span class="clip">${v ? esc(v) : '術式マスタに書かれていません'}</span></span>${icon('copy', 20)}</button>`).join('')}
      <button data-copy="all"><span>3 つまとめてコピー</span>${icon('copy', 20)}</button></div>` : ''}
    ${none.map((x) => `<div class="opt"><span>${esc(x.token)}<small class="warn" style="display:block">術式マスタにありません</small></span><button class="ln s" data-proc="${esc(x.token)}">術式を選ぶ</button></div>`).join('')}
    ${!ps.length ? `<div class="opt"><span><small>この写真の術式</small></span><button class="ln s" data-proc="">術式を選ぶ</button></div>` : ''}`;
}
function copyTexts(rows: MS.MasterRow[]): [string, string][] {
  const each = (f: (r: MS.MasterRow) => string) => (rows.length === 1 ? f(rows[0]) : rows.filter(f).map((r) => `${r.name}：${f(r)}`).join('\n'));
  return [
    ['術式名', rows.map((r) => r.name).join('、')],
    ['リスク・副作用', each((r) => r.risk)],
    ['費用', each((r) => r.price)],
  ];
}
async function copy(which: string) {
  const texts = copyTexts([...new Set(procs().map((x) => x.row).filter((r): r is MS.MasterRow => !!r))]);
  const t = which === 'all' ? texts.filter(([, v]) => v).map(([k, v]) => `【${k}】${v.includes('\n') ? '\n' : ''}${v}`).join('\n') : texts[Number(which)][1];
  try {
    await navigator.clipboard.writeText(t);
    toast(which === 'all' ? '3 つまとめてコピーしました' : `${texts[Number(which)][0]}をコピーしました`);
  } catch {
    toast('コピーできませんでした。もう一度押してください', { error: true });
  }
}
function chooseProc(token: string) {
  const rows = MS.master()?.rows ?? [];
  const o = overlay(token ? `「${token}」の術式を選ぶ` : '術式を選ぶ', `<div class="ov-b"><div style="max-width:640px;margin:0 auto;display:grid;gap:8px"><label class="find">${icon('search', 20)}<input type="text" data-q placeholder="術式の名前" aria-label="術式の名前"></label><div class="ov-rows"></div></div></div>`);
  const list = o.el.querySelector('.ov-rows')!;
  const q = o.el.querySelector<HTMLInputElement>('[data-q]')!;
  const draw1 = () => {
    const w = q.value.normalize('NFKC').trim().toLowerCase();
    const hit = rows.filter((r) => !w || [r.name, r.subtitle, ...r.aliases].some((x) => x.normalize('NFKC').toLowerCase().includes(w)));
    list.innerHTML = hit.map((r) => `<button data-row="${rows.indexOf(r)}"><span>${esc(r.name)}</span><small>${esc(r.subtitle || r.aliases.join('・'))}</small></button>`).join('') || '<small>当たる術式がありません。TOP の「術式マスタ」で足せます</small>';
    on(list, '[data-row]', (b) => {
      const m = picks.get(pickKey()) ?? new Map<string, string>();
      picks.set(pickKey(), m.set(token, rows[Number(b.dataset.row)].name));
      o.close();
      draw();
    });
  };
  q.oninput = draw1;
  draw1();
}

/* ---------- 画面 ---------- */
function draw() {
  if (!S.doc || !S.type) return openTypes();
  fetchAhead();
  const t = S.type, fs = pagesOut(), r = current();
  const tick = `<span class="tick on">${icon('check', 14)}</span>`;
  const save = () => {
    if (!S.patient) return '<small>端末の写真から作ったものは、Dropbox には保存しません</small>';
    if (r) {
      if (r.saving) return `<span class="ok"><span class="m-spin"></span><span>Dropbox に保存中　${num(`${r.saved} / ${r.files.length}`)} 枚</span></span>`;
      if (r.folder && r.saved >= r.files.length) return `<span class="ok">${tick}<b>Dropbox に ${num(r.files.length)} 枚保存しました</b></span><small>${esc(r.folder.replace(/^\//, '').replace(/\//g, ' / '))}</small>`;
      if (r.error)
        return `<p class="alert">${icon('warn', 18)}<span>${r.saved ? `${r.files.length} 枚のうち ${r.saved} 枚だけ保存できました。` : 'Dropbox に保存できませんでした。'}${esc(r.error)}</span></p>
          ${r.relogin ? `<button class="sub" data-relogin>ログインし直す</button><small>Dropbox の画面に移ります。先にダウンロードしてから押してください。戻ったら、TOP の最近の患者の「続きから」で開けます</small>` : `<button class="sub" data-savemore>${icon('refresh', 18)}${r.saved ? `残りの ${r.files.length - r.saved} 枚を` : ''}もう一度保存</button>`}`;
      return canSave() ? `<button class="sub" data-savemore>${icon('folder', 18)}Dropbox にも保存</button>` : '';
    }
    if (!canSave()) return '<small>Dropbox にログインすると、作成済みにも保存できます</small>';
    return `<small>書き出すときに、Dropbox にも保存するか聞きます（保存先：${esc(showFolder(dbx.createdFolder(S.patient, { rounds: roundsNow(), what: S.type!.name, date: new Date() })))}）</small>`;
  };
  const main = busy
    ? `<span class="ok" data-busy><span data-ring></span><span data-msg>${busy.text}</span></span><button class="sub" data-stop>やめる</button>`
    : r
      ? r.giving && !r.given
        ? `<span class="ok"><span class="m-spin"></span><span>${num(r.files.length)} 枚を${r.shared ? '渡しています' : 'ダウンロード中'}</span></span>`
        : r.given
        ? `<span class="ok">${tick}<b>${num(r.files.length)} 枚を${r.shared ? '共有シートに渡しました' : 'ダウンロードしました'}</b></span><button class="sub" data-again>${icon('share', 18)}もう一度${r.shared ? '共有シートを開く' : 'ダウンロード'}</button>`
        : `<button class="go" data-again>${icon('share', 18)}共有シートを開く</button><small>画像はできています。「画像を保存」で写真に入ります</small>`
      : `<button class="go" data-run ${fs.length ? '' : 'disabled'}>${icon('share', 18)}${fs.length} 枚を書き出す</button>`;
  const root = view('as-export', () => `${bar('export', 'photos')}<div class="two"><main class="main"><div class="hd"><h1>${esc(S.type!.name)} ${num(fs.length)} 枚</h1><small>${png(S.doc!) ? 'PNG（透明）' : 'JPEG'}・${num(`${t.w}×${t.h}`)}${clinicName() ? `・${esc(clinicName())}` : ''}</small></div>
      <div class="files ${png(S.doc!) ? 'clear' : ''} ${fs.length < 3 ? 'big' : ''}">${fs.map(({ p, name }) => `<div>${pic(S.doc!, p, 400)}<small class="num">${esc(name)}.${png(S.doc!) ? 'png' : 'jpg'}</small></div>`).join('')}</div>
      ${r && !busy ? `<div class="hr"></div><div class="ch"><button data-go="types">${icon('grid', 18)}ほかのテンプレも作る</button><button data-manual>${icon('layers', 18)}カスタムで続きを編集</button><button data-go="top">TOP へ</button></div>` : ''}</main>
    <aside class="side"><div class="sent">${main}${save()}</div>
      <div><h3 style="padding-bottom:8px">Canva に貼る文字</h3>${copyHtml()}</div></aside></div>`);
  const at = root.querySelector('[data-ring]');
  if (at && busy) {
    const g = ring(busy.p);
    at.replaceWith(g.el);
    setBusy = (text, p) => {
      if (!busy) return;
      Object.assign(busy, { text, p });
      const m = host.app.querySelector('[data-msg]');
      if (m) m.textContent = text;
      g.set(p);
    };
  }
  const leave = (f: () => void) => () => (busy?.stop.abort(), f());
  on(root, '[data-go="photos"]', leave(openPhotos));
  on(root, '[data-go="types"]', leave(openTypes));
  on(root, '[data-go="patient"]', leave(backToPatient));
  on(root, '[data-go="top"]', leave(() => showTop()));
  on(root, '[data-manual]', () => void startManual({ from: 'doc', doc: onlyUsed(S.doc!) }, openExport));
  on(root, '[data-run]', () => void run());
  on(root, '[data-stop]', () => busy?.stop.abort());
  on(root, '[data-again]', () => void give(current()!));
  on(root, '[data-savemore]', () => void save1(current()!));
  on(root, '[data-relogin]', async (b) => {
    if (!saveWork() && !confirm('途中の作業を、この端末に残せませんでした。\nログインの画面に移ると、今の調整は消えます。\n\nこのまま進みますか？')) return;
    b.disabled = true;
    await dbx.loginAgain().catch((e) => {
      b.disabled = false;
      toast(String((e as Error).message ?? e), { error: true, ms: 5000 });
    });
  });
  on(root, '[data-copy]', (b) => void copy(b.dataset.copy!));
  on(root, '[data-proc]', (b) => chooseProc(b.dataset.proc!));
}
let setBusy: (text: string, p: number) => void = () => {};

/** 次に始めるときの形。テンプレのままなら、そのテンプレ */
const typeOut = () => (S.type!.id !== 'now' && untouched() ? S.type! : typeNow());

/* ---------- 書き出す ---------- */
async function run() {
  if (busy) return;
  const doc = S.doc!, off = offKey(), fs = pagesOut(), what = S.type!.name;
  // 患者を選んでいるときは、書き出しの最初に毎回「Dropbox にも保存しますか？」と聞く
  const wantSave = canSave() && (await askSave(S.patient!, { rounds: roundsNow(), what, date: new Date() }, fs.length));
  const stop = new AbortController();
  busy = { text: '準備中', p: 0, stop };
  draw();
  const part: Doc = { ...doc, pages: fs.map((f) => f.p) };
  let files: File[];
  try {
    const got = await withFull(
      allPhotos(part).map((l) => l.shotId),
      (n, all) => {
        stop.signal.throwIfAborted();
        setBusy(`元の写真を読み込み中　${n} / ${all} 枚`, (n / Math.max(1, all)) * 0.6);
      },
      () =>
        exportDoc(part, ctx, png(part) ? 'image/png' : 'image/jpeg', {
          signal: stop.signal,
          names: (_, i) => fs[i].name,
          onPage: (n, all) => setBusy(`画像を作成中　${n} / ${all} 枚`, 0.6 + (n / all) * 0.4),
        }),
    );
    stop.signal.throwIfAborted();
    files = got.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
  } catch (e) {
    busy = null;
    if (shown()) draw();
    if (stop.signal.aborted) return toast('書き出しをやめました');
    console.error(e);
    toast(`書き出せませんでした。${String((e as Error).message ?? e)}`, { error: true, ms: 6000 });
    const b = host.app.querySelector<HTMLElement>('[data-run]');
    if (b) shake(b);
    return;
  }
  busy = null;
  const r: Out = { doc, off, files, given: false, giving: false, shared: canShare(files), date: new Date(), saving: false, saved: 0, folder: '', error: '', relogin: false };
  out = r;
  if (S.patient) host.pushRecent(S.patient, { lastA: what });
  rememberType(typeOut());
  const save = wantSave ? save1(r) : null;
  await give(r);
  await save;
}
/** 端末に渡す。共有シートは、押してから時間がたつと開けないことがある。そのときは、もう一度押してもらう */
async function give(r: Out) {
  if (r.giving) return;
  r.giving = true;
  if (shown()) draw();
  try {
    await giveFiles(r.files);
    r.given = true;
  } catch (e) {
    const name = (e as Error).name;
    if (name !== 'AbortError' && name !== 'NotAllowedError') {
      console.error(e);
      toast('画像を渡せませんでした。もう一度押してください', { error: true });
    }
  }
  r.giving = false;
  if (shown()) draw();
}
/** Dropbox の作成済みに保存。途中で失敗したら、次は残りだけを送る */
async function save1(r: Out) {
  const p = S.patient;
  if (!p || r.saving || r.saved >= r.files.length) return;
  const to = { rounds: roundsNow(), what: S.type!.name, date: r.date };
  const from = r.saved;
  Object.assign(r, { saving: true, error: '', relogin: false });
  if (shown()) draw();
  try {
    const { folder } = await dbx.uploadCreated(p, to, r.files.slice(from), (n) => {
      r.saved = from + n;
      if (shown() && current() === r) draw();
    });
    r.folder = folder;
    toast(`Dropbox の作成画像に ${r.files.length} 枚保存しました`);
    forgetMade(p);
  } catch (e) {
    console.error(e);
    r.error = String((e as Error).message ?? e);
    r.relogin = e instanceof dbx.NeedRelogin || !dbx.isLoggedIn();
    toast('Dropbox に保存できませんでした', { error: true, ms: 5000 });
  }
  r.saving = false;
  if (shown()) draw();
}
