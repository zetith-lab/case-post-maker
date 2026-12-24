/** ダウンロード：Dropbox の写真を、加工せず元のファイルのまま保存する（撮影回を選ぶ → 写真を選ぶ → 保存） */
import * as dbx from '../dropbox';
import { feedbackBtn } from '../feedback';
import { icon } from '../icons';
import { backBtn } from '../ui/back';
import { pop, ring, skeleton, toast } from '../ui/motion';
import { zipOf, type ZipItem } from '../doc/export';
import { canShare, giveFiles } from './files';
import { esc, num, on, view } from './parts';
import { clearQuery, showTop } from './top';
import { host, reset, roundWord, useRoot } from './state';

/** 一度に渡す量。iPad は共有シートに渡せる量とメモリのため小さく分ける。Mac の ZIP は 1 つで 4GB まで */
export const LIMIT = { share: { files: 20, bytes: 120e6 }, zip: { files: Infinity, bytes: 2e9 }, parallel: 3 };
/** 大きさが分からないファイルは、このくらいとみなす */
const GUESS = 8e6;
const THUMB = 'w640h480';

interface Group {
  key: string;
  /** 画面の名前（ZIP の中のフォルダ名にもなる） */
  name: string;
  note: string;
  made: boolean;
  files: dbx.Entry[];
}
interface Cur {
  p: dbx.Patient;
  groups: Group[] | null;
  /** 作成済みの画像を探している */
  finding: boolean;
  on: Set<string>;
  /** 外した写真 */
  off: Set<string>;
  /** 縮小した写真（この画面を離れたら手放す）。空文字は「見本を出せない」 */
  thumbs: Map<string, string>;
  error: string;
}
let cur: Cur | null = null;
/** 縮小した写真を取っている合図（画面を離れるとやめる） */
let look = 0;

const sizeOf = (l: dbx.Entry[]) => l.reduce((v, e) => v + (e.size ?? GUESS), 0);
const mb = (l: dbx.Entry[]) => (l.length && l.every((e) => e.size) ? `約 ${Math.max(1, Math.round(sizeOf(l) / 1e6))} MB` : '');
const chosen = () => cur!.groups!.filter((g) => cur!.on.has(g.key));
const picked = () => chosen().flatMap((g) => g.files.filter((e) => !cur!.off.has(e.path)).map((e) => ({ e, dir: g.name })));
/** この端末は、共有シートから写真アプリに入れられるか */
const sharing = () => canShare([new File(['x'], 'a.jpg', { type: 'image/jpeg' })]);

/** 画面を離れるとき：写真を手放す */
function leave() {
  look++;
  for (const u of cur?.thumbs.values() ?? []) if (u) URL.revokeObjectURL(u);
  cur = null;
}

const head = (p: dbx.Patient, step: 0 | 1) => {
  const S = ['撮影回', '写真を選んで保存'];
  return `<header class="bar"><div class="bar-l">${backBtn({ attrs: 'data-back' })}<span class="who"><b>${esc(p.kana || '—')}</b> <small class="num">${esc(p.karte)}</small></span></div>
    <nav class="steps" aria-label="手順">${S.map((l, i) => `${i ? icon('chev', 14) : ''}${i < step ? `<button data-back>${l}</button>` : `<span class="${i === step ? 'now' : ''}" ${i === step ? 'aria-current="step"' : ''}>${l}</span>`}`).join('')}</nav>
    <div class="bar-r">${feedbackBtn().replace('class="ib"', 'class="ic"')}</div></header>`;
};

/* ---------- 撮影回 ---------- */
export async function openSave(p: dbx.Patient) {
  leave();
  useRoot();
  // ほかのモードで開いていた写真は手放す（続きの記録は残る）
  reset(null, []);
  const c: Cur = (cur = { p, groups: null, finding: true, on: new Set(), off: new Set(), thumbs: new Map(), error: '' });
  drawRounds();
  try {
    const list = await dbx.sessions(p);
    if (cur !== c) return;
    c.groups = list.map((s) => ({ key: s.name, name: s.name === '(直下)' ? '回の分かれていない写真' : roundWord(host.roundLabel(s.name, dbx.isBefore(s))), note: '', made: false, files: s.files }));
    // 別のフォルダが同じ名前になるときは、元のフォルダ名を添える
    for (const g of c.groups) if (c.groups.some((x) => x !== g && x.name === g.name)) g.name = `${g.name}（${g.key}）`;
  } catch (e) {
    if (cur !== c) return;
    c.error = String((e as Error).message ?? e);
  }
  drawRounds();
  if (c.error) return;
  const made = await dbx.listCreated(p);
  const files = await Promise.all(made.map((m) => dbx.listFolder(m.path).then((l) => l.filter((e) => e.tag === 'file' && /\.(jpe?g|png)$/i.test(e.name)), () => [])));
  if (cur !== c) return;
  c.finding = false;
  made.forEach((m, i) => {
    if (files[i].length) c.groups!.push({ key: m.path, name: `作成済み ${m.date} ${m.what}（${m.round}）`, note: m.date.replace(/-/g, '/'), made: true, files: files[i].sort((a, b) => a.name.localeCompare(b.name)) });
  });
  if (host.screen() === 'as-save') drawRounds();
}

function drawRounds() {
  const c = cur!;
  const row = (g: Group) => `<button class="ses ${c.on.has(g.key) ? 'on' : ''}" data-g="${esc(g.key)}" aria-pressed="${c.on.has(g.key)}"><span class="tick">${icon('check', 14)}</span><b style="grid-column:span 2">${esc(g.name)}</b><small>${num(g.files.length)} 枚</small></button>`;
  const shots = c.groups?.filter((g) => !g.made) ?? [], made = c.groups?.filter((g) => g.made) ?? [];
  const n = c.groups ? chosen().reduce((v, g) => v + g.files.length, 0) : 0;
  const root = view('as-save', () => `${head(c.p, 0)}<main class="main sv">
      <div><h1>保存する撮影回を選ぶ</h1><small>${esc([c.p.procedures.replace(/_/g, '・'), c.p.doctor].filter(Boolean).join('・'))}　いくつでも選べます</small></div>
      ${c.error
        ? `<p class="alert">${icon('warn', 18)}<span>${esc(c.error)}</span></p><div><button class="sub" data-again>${icon('refresh', 18)}もう一度</button></div>`
        : !c.groups
          ? skeleton(4, 56)
          : `<div class="rows">${shots.map(row).join('') || '<small>写真がありません</small>'}</div>
            <h3>作成済みの画像</h3><div class="rows">${made.map(row).join('')}${c.finding ? skeleton(1, 56) : made.length ? '' : '<small>まだありません</small>'}</div>`}
    </main><div class="sv-foot"><span>${n ? `${num(n)} 枚` : '<small>撮影回を選んでください</small>'}</span><button class="go" data-next ${n ? '' : 'disabled'}>写真を選ぶ${icon('chev', 18)}</button></div>`);
  on(root, '[data-back]', () => (leave(), showTop()));
  on(root, '[data-again]', () => void openSave(c.p));
  on(root, '[data-g]', (b) => {
    const k = b.dataset.g!;
    c.on.has(k) ? c.on.delete(k) : c.on.add(k);
    drawRounds();
    const now = [...host.app.querySelectorAll<HTMLElement>('[data-g]')].find((x) => x.dataset.g === k);
    if (now) pop(now.querySelector('.tick')!), now.focus({ preventScroll: true });
  });
  on(root, '[data-next]', () => {
    clearQuery();
    host.pushRecent(c.p);
    openPick();
  });
}

/* ---------- 写真を選ぶ ---------- */
function openPick() {
  const c = cur!;
  const list = chosen();
  const cell = (e: dbx.Entry) => `<button data-f="${esc(e.path)}"><span class="im"></span><span class="tick">${icon('check', 14)}</span><small>${esc(e.name)}</small></button>`;
  const root = view('as-save-pick', () => `${head(c.p, 1)}<main class="main sv">
      <div><h1>保存する写真を選ぶ</h1><small>いらない写真は、押すと外せます。加工せず、元の写真のまま保存します</small></div>
      ${list.map((g, i) => `<section data-sec="${i}"><div class="hd"><h3>${esc(g.name)}</h3><button class="ln" data-all="${i}"></button></div><div class="sv-grid">${g.files.map(cell).join('')}</div></section>`).join('')}
    </main><div class="sv-foot"></div>`);
  scrollTo(0, 0);
  on(root, '[data-back]', () => {
    look++;
    drawRounds();
  });
  on(root, '[data-f]', (b) => {
    const k = b.dataset.f!;
    c.off.has(k) ? c.off.delete(k) : c.off.add(k);
    mark(root);
    pop(b.querySelector('.tick')!);
  });
  on(root, '[data-all]', (b) => {
    const g = list[Number(b.dataset.all)];
    const all = g.files.every((e) => !c.off.has(e.path));
    for (const e of g.files) all ? c.off.add(e.path) : c.off.delete(e.path);
    mark(root);
  });
  mark(root);
  void fill(root, list.flatMap((g) => g.files));
}

/** 選んでいる印と、下の帯だけを書き換える（写真は読み直さない） */
function mark(root: HTMLElement) {
  const c = cur!;
  root.querySelectorAll<HTMLElement>('[data-f]').forEach((b) => {
    const yes = !c.off.has(b.dataset.f!);
    b.classList.toggle('on', yes);
    b.setAttribute('aria-pressed', String(yes));
  });
  chosen().forEach((g, i) => (root.querySelector(`[data-all="${i}"]`)!.textContent = g.files.every((e) => !c.off.has(e.path)) ? 'すべて外す' : 'すべて選ぶ'));
  const l = picked(), size = mb(l.map((x) => x.e));
  const share = sharing();
  const times = share ? split(l).length : 1;
  const foot = root.querySelector<HTMLElement>('.sv-foot')!;
  foot.innerHTML = `<span>${l.length ? `<b>${num(l.length)} 枚</b>${size ? `　<small>${size}</small>` : ''}` : '<small>写真を選んでください</small>'}<small class="nt">${
    share ? `${times > 1 ? `写真が多いので ${times} 回に分けて保存します。` : ''}写真アプリに残ります（iCloud 写真がオンなら iCloud にも）` : `${l.length > 1 ? '1 つの ZIP にまとめて、' : ''}この端末のダウンロードに残ります`
  }</small></span><button class="go" data-save ${l.length ? '' : 'disabled'}>${icon(share ? 'share' : 'down', 18)}${share ? '写真に保存' : 'ダウンロード'}</button>`;
  on(foot, '[data-save]', () => void save(l));
}

/** 縮小した写真を、上から順に埋める */
async function fill(root: HTMLElement, files: dbx.Entry[]) {
  const c = cur!, my = ++look;
  const show = (e: dbx.Entry) => {
    const at = [...root.querySelectorAll<HTMLElement>('[data-f]')].find((b) => b.dataset.f === e.path)?.querySelector('.im');
    const u = c.thumbs.get(e.path);
    if (!at || u === undefined) return;
    if (!u) return void (at.innerHTML = '<small>見本を出せません</small>');
    const img = new Image();
    img.alt = '';
    img.src = u;
    at.replaceChildren(img);
  };
  files.forEach(show);
  const rest = files.filter((e) => !c.thumbs.get(e.path));
  const parts: dbx.Entry[][] = [];
  for (let i = 0; i < rest.length; i += 25) parts.push(rest.slice(i, i + 25));
  await lanes(parts, 2, async (part) => {
    if (my !== look) return;
    let got: (File | null)[] = [];
    try {
      got = await dbx.thumbnails(part.map((e) => e.path), undefined, THUMB);
    } catch (e) {
      console.error(e); // 見本が出せなくても、保存はできる
    }
    if (my !== look) return;
    part.forEach((e, i) => (c.thumbs.set(e.path, got[i] ? URL.createObjectURL(got[i]!) : ''), show(e)));
  });
}
/** n 本ずつ並べて進める */
async function lanes<T>(list: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let at = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    for (let i; (i = at++) < list.length; ) await fn(list[i], i);
  }));
}

/* ---------- 保存 ---------- */
type Item = { e: dbx.Entry; dir: string };
/** 一度に渡せる量に分ける */
function split(l: Item[]): Item[][] {
  const max = sharing() ? LIMIT.share : LIMIT.zip;
  const out: Item[][] = [];
  let size = 0;
  for (const x of l) {
    const s = x.e.size ?? GUESS;
    const last = out[out.length - 1];
    if (last && last.length < max.files && size + s <= max.bytes) last.push(x), (size += s);
    else out.push([x]), (size = s);
  }
  return out;
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** 同じ名前の写真が並ぶときは後ろに番号を付ける（共有シートで上書きされないように） */
function unique(files: File[]): File[] {
  const used = new Set<string>();
  return files.map((f) => {
    let name = f.name;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = f.name.replace(/(\.[^.]*)?$/, (e) => ` (${n})${e}`);
    used.add(name.toLowerCase());
    return name === f.name ? f : new File([f], name, { type: f.type });
  });
}

async function save(list: Item[]) {
  const share = sharing();
  const parts = split(list);
  const stop = new AbortController();
  const el = document.createElement('div');
  el.className = 'as sv-dlg';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', '写真の保存');
  el.innerHTML = '<div class="box"></div>';
  const box = el.firstElementChild as HTMLElement;
  const close = () => {
    stop.abort();
    el.remove();
    removeEventListener('keydown', key, true);
    host.app.querySelector<HTMLElement>('[data-save]')?.focus();
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') ev.stopPropagation(), close();
  };
  addEventListener('keydown', key, true);
  document.body.append(el);

  const failed: Item[] = [];
  let why = '';
  let saved = 0;
  const all = list.length;
  for (const [n, part] of parts.entries()) {
    const nth = parts.length > 1 ? `（${n + 1} / ${parts.length} 回目）` : '';
    const r = ring(0);
    box.innerHTML = `<h2>写真を用意しています${nth}</h2><div class="busyline"><span data-ring></span><span><b class="num" data-n>0 / ${part.length}</b> 枚</span><button class="ln" data-x>取り消す</button></div>`;
    box.querySelector('[data-ring]')!.replaceWith(r.el);
    on(box, '[data-x]', close);
    box.querySelector<HTMLElement>('[data-x]')!.focus();
    const got: (File | null)[] = part.map(() => null);
    let done = 0;
    await lanes(part, LIMIT.parallel, async (x, i) => {
      if (stop.signal.aborted) return;
      try {
        got[i] = await dbx.download(x.e.path, stop.signal);
      } catch (e) {
        if (stop.signal.aborted) return;
        failed.push(x);
        why = String((e as Error).message ?? e);
      }
      done++;
      box.querySelector('[data-n]')!.textContent = `${done} / ${part.length}`;
      r.set(done / part.length);
    });
    if (stop.signal.aborted) return;
    const ok = part.flatMap((x, i) => (got[i] ? [{ dir: x.dir, file: got[i]! }] : []));
    if (!ok.length) continue;
    if (share) {
      if (!(await hand(box, unique(ok.map((x) => x.file)), nth, close, stop.signal))) return;
    } else if (all === 1) await giveFiles([ok[0].file]);
    else {
      const items: ZipItem[] = ok.map((x) => ({ name: x.file.name, dir: x.dir, blob: x.file }));
      try {
        const zip = await zipOf(items);
        if (stop.signal.aborted) return;
        await giveFiles([new File([zip], `症例写真_${today()}${parts.length > 1 ? `_${n + 1}` : ''}.zip`, { type: 'application/zip' })]);
      } catch (e) {
        console.error(e);
        failed.push(...part.filter((_, i) => got[i]));
        why = 'ZIP を作れませんでした。写真を減らして試してください';
        continue;
      }
    }
    saved += ok.length;
  }
  if (!failed.length) {
    close();
    return toast(share ? `${saved} 枚を渡しました` : `${saved} 枚をダウンロードしました`);
  }
  box.innerHTML = `<h2>${failed.length} 枚を保存できませんでした</h2><p>${saved ? `ほかの ${saved} 枚は${share ? '渡しました' : 'ダウンロードしました'}。` : ''}<small style="display:block">${esc(why)}</small></p>
    <div class="acts"><button class="sub" data-x>閉じる</button><button class="go" data-again>${icon('refresh', 18)}もう一度</button></div>`;
  on(box, '[data-x]', close);
  on(box, '[data-again]', () => (close(), void save(failed)));
  box.querySelector<HTMLElement>('[data-again]')!.focus();
}

/** 共有シートは、押した直後でないと開けない。用意ができてから、もう一度押してもらう */
function hand(box: HTMLElement, files: File[], nth: string, close: () => void, signal: AbortSignal): Promise<boolean> {
  return new Promise((res) => {
    signal.addEventListener('abort', () => res(false), { once: true });
    box.innerHTML = `<h2>用意ができました${nth}</h2><p>次の画面で「${files.length > 1 ? `${files.length} 枚の画像を保存` : '画像を保存'}」を選びます</p><p class="warn" data-err hidden></p>
      <div class="acts"><button class="sub" data-x>やめる</button><button class="go" data-give>${icon('share', 18)}${files.length} 枚を写真に保存</button></div>`;
    on(box, '[data-x]', close);
    on(box, '[data-give]', async (b) => {
      b.disabled = true;
      try {
        await giveFiles(files);
        res(true);
      } catch (e) {
        b.disabled = false;
        if ((e as Error).name === 'AbortError') return; // 共有シートを閉じただけ
        const m = box.querySelector<HTMLElement>('[data-err]')!;
        m.hidden = false;
        m.textContent = '保存の画面を開けませんでした。もう一度押すか、写真を減らして試してください';
      }
    });
    box.querySelector<HTMLElement>('[data-give]')!.focus();
  });
}
