/**
 * ③ 手動: Canva の簡易版の編集画面。入口は openManual だけ。
 *
 * 写真は shotId で参照し、描くたびに ctx から受け取る。小さい画像・ロゴは images.ts の置き場から補う
 * （書き出す側は `manualCtx(ctx)` で包んだ ctx を使い、先に `prepareImages(doc)` を待つ）。
 */
import './manual.css';
import type { Doc, Layer, Page, PhotoLayer, RenderCtx, TextLayer } from '../doc/types';
import { FONTS, LOGO_SHAPES } from '../finish';
import { newDoc, newLayer, newPage, renderPage } from './deps';
import { toast } from '../ui/motion';
import { ask, esc, h, ic, sheet } from './dom';
import { addImage, manualCtx, onImageReady, prepareImages } from './images';
import { makeLayers } from './layers';
import { carryShots, copyPage, fitText, freshIds, isLight, mapLayers, moveBy } from './ops';
import { copyThumb, makePanel } from './panel';
import type { LogoLayerEx } from './panel';
import { makeStage } from './stage';
import { Ed } from './state';
import type { ShotChoice } from './state';
import { listTemplates, removeTemplate, saveTemplate } from './templates';

export { manualCtx, prepareImages };
export type { ShotChoice };
export interface ManualOptions {
  /** 続きから直す作品。無ければ白紙（1080×1350）から */
  doc?: Doc;
  ctx: RenderCtx;
  /** 選べる写真（術前・術後など） */
  shots?: ShotChoice[];
  /** 「戻る」。直した作品を渡す */
  onExit(doc: Doc): void;
  /** 「書き出し」。明るさ・色味を使っていれば、この前に一度だけ注意を出し doc.toneWarned を立てる */
  onExport(doc: Doc): void;
}

const SIDE_KEY = 'aligne-manual-ui-v1';

export function openManual(root: HTMLElement, opts: ManualOptions): void {
  const ctx = manualCtx(opts.ctx);
  const ed = new Ed(opts.doc?.pages.length ? opts.doc : newDoc(newPage(1080, 1350)), ctx, opts.shots ?? []);
  const ui: { side: boolean; layers: boolean } = { side: true, layers: true };
  try {
    Object.assign(ui, JSON.parse(localStorage.getItem(SIDE_KEY) ?? '{}'));
  } catch {
    /* 既定のまま */
  }

  const el = h(`<div class="mn">
    <header class="mn-top">
      <button class="mn-txt" data-do="exit">${ic('back', 20)}戻る</button>
      <div class="mn-title">手動で作る<small></small></div>
      <div class="mn-tools">
        <button class="mn-ib" data-do="undo" aria-label="取り消す" title="取り消す（⌘Z）">${ic('undo')}</button>
        <button class="mn-ib" data-do="redo" aria-label="やり直す" title="やり直す（⇧⌘Z）">${ic('redo')}</button>
        <span class="mn-zoom"><button class="mn-ib s" data-do="zout" aria-label="縮小">${ic('minus', 18)}</button><button class="mn-zv" data-do="fit" title="全体を表示" aria-label="全体を表示"></button><button class="mn-ib s" data-do="zin" aria-label="拡大">${ic('plus', 18)}</button></span>
        <button class="mn-ib" data-do="multi" aria-label="複数を選ぶ" title="複数を選ぶ（Shift を押しながらでも選べます）">${ic('group')}</button>
        <button class="mn-ib" data-do="side" aria-label="右の設定を開く・閉じる" title="右の設定を開く・閉じる">${ic('side')}</button>
      </div>
      <button class="mn-ok" data-do="export">${ic('share', 18)}書き出し</button>
    </header>
    <nav class="mn-rail" aria-label="追加">
      ${[['photo', 'photos', '写真'], ['text', 'text', '文字'], ['shape', 'shapes', '図形'], ['image', 'plus', '画像'], ['logo', 'logo', 'ロゴ'], ['tpl', 'layers', 'テンプレ']]
        .map(([k, i, t]) => `<button data-add="${k}" aria-label="${k === 'tpl' ? 'マイテンプレート' : `${t}を追加`}">${ic(i, 24)}<span>${t}</span></button>`).join('')}
    </nav>
    <main class="mn-main"></main>
    <aside class="mn-side"><div class="mn-panel"></div>
      <section class="mn-layers"><button class="mn-lh" data-do="layers" aria-expanded="true">${ic('layers', 17)}<b>レイヤー</b><small></small>${ic('chev', 14)}</button><div class="mn-ll"></div></section></aside>
    <footer class="mn-pages" aria-label="ページ"></footer>
    <input type="file" accept="image/*" multiple hidden>
  </div>`);
  root.replaceChildren(el);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;

  const stage = makeStage(ed, ctx, {
    zoom: (z) => ($('.mn-zv').textContent = `${Math.round(z * 100)}%`),
    pickPhoto: (id) => pickShots([id]),
    locked: () => toast('ロックしています。レイヤーの一覧で外せます'),
  });
  $('.mn-main').append(stage.el);
  stage.fit();

  /** 知らせの「元に戻す」。そのあと別の操作をしていたら、違うものを戻さないように何もしない */
  const undoThis = () => {
    const d = ed.doc;
    return () => (ed.doc === d && el.isConnected ? ed.undo() : toast('そのあと別の操作をしたので、上の「取り消す」で順番に戻してください'));
  };

  /* ---------- 追加 ---------- */
  const short = () => Math.min(ed.page.w, ed.page.h);
  /** 真ん中に置く。同じ場所に重なるなら少しずらす */
  const add = (ls: Layer[], center = true) => {
    const p = ed.page;
    let L = ls;
    if (center && ls.length === 1) {
      let l = { ...ls[0], x: (p.w - ls[0].w) / 2, y: (p.h - ls[0].h) / 2 };
      const d = Math.round(short() * 0.03);
      while (p.layers.some((q) => Math.abs(q.x + q.w / 2 - l.x - l.w / 2) < 2 && Math.abs(q.y + q.h / 2 - l.y - l.h / 2) < 2)) l = moveBy(l, d, d);
      L = [l];
    }
    ed.sel = new Set(L.map((l) => l.id));
    ed.crop = null;
    ed.edit((q) => ({ ...q, layers: [...q.layers, ...L] }));
    return L;
  };
  const addText = (k: string) => {
    const s = short() / 1080;
    const W = ed.page.w;
    const T: Record<string, Partial<TextLayer>> = {
      title: { text: '見出し', size: 96 * s, weight: 700, align: 'center', w: W * 0.8, font: FONTS[0].css, lineHeight: 1.25 },
      body: { text: '文字を入力', size: 40 * s, weight: 500, align: 'left', w: W * 0.6, font: FONTS[1].css, lineHeight: 1.5 },
      list: { text: '鼻尖形成\n鼻翼縮小\n軟骨移植', size: 44 * s, weight: 500, align: 'left', w: W * 0.5, font: FONTS[1].css, bullet: 'check', lineHeight: 1.6 },
      band: { text: '施術内容', size: 48 * s, weight: 700, align: 'center', color: '#ffffff', w: W * 0.4, font: FONTS[1].css, lineHeight: 1.3, band: { color: '#111111', padding: Math.round(16 * s), radius: 0 } },
      tate: { text: '縦書きの文字', size: 64 * s, weight: 500, align: 'left', vertical: true, w: 90 * s, h: 560 * s, font: FONTS[0].css, lineHeight: 1.5 },
    };
    const [l] = add([fitText(newLayer('text', T[k]) as TextLayer)]);
    stage.startText(l.id);
  };
  const addShape = (k: string) => {
    const s = short() / 1080;
    const line = { width: Math.max(2, Math.round(6 * s)), color: '#111111' };
    const base = {
      rect: { shape: 'rect', w: 400 * s, h: 260 * s },
      round: { shape: 'rect', w: 400 * s, h: 260 * s, radius: 32 * s },
      ellipse: { shape: 'ellipse', w: 300 * s, h: 300 * s },
      line: { shape: 'line', w: 420 * s, h: 24 * s, fill: null, stroke: line },
      arrow: { shape: 'arrow', w: 420 * s, h: 60 * s, fill: null, stroke: line },
      chevron: { shape: 'chevron', w: 60 * s, h: 120 * s, fill: null, stroke: { ...line, width: 12 * s } },
    }[k] as Parameters<typeof newLayer>[1];
    add([newLayer('shape', base as never)]);
  };
  const addPhotos = (k: string) => {
    const { w: W, h: H } = ed.page;
    const gap = Math.round(short() * 0.01);
    const label = (t: string): PhotoLayer['label'] => ({ text: t, style: 'corner', pos: 'bl', size: 3.4, color: '#ffffff', bandColor: '#111111' });
    const slot = (x: number, y: number, w: number, hh: number, role: PhotoLayer['role'], pairId?: string): Layer =>
      newLayer('photo', { x, y, w, h: hh, role, pairId, label: role === 'single' ? null : label(role === 'before' ? 'BEFORE' : 'AFTER') } as never);
    const pid = () => Math.random().toString(36).slice(2, 10);
    let L: Layer[];
    if (k === 'one') {
      const w = Math.min(W * 0.7, H * 0.56);
      L = [slot(0, 0, w, w * 1.25, 'single')];
    } else {
      // lr = 左右、tb = 上下、four = 左右のペアを 2 段
      const cols = k === 'tb' ? 1 : 2, rows = k === 'lr' ? 1 : 2;
      const w = k === 'tb' ? Math.min(W, ((H - gap) / 2) * 1.2) : (W - gap) / 2;
      const hh = Math.min(k === 'tb' ? w / 1.2 : w * 1.25, (H - gap * (rows - 1)) / rows);
      const x0 = (W - w * cols - gap * (cols - 1)) / 2, y0 = (H - hh * rows - gap * (rows - 1)) / 2;
      const ids = [pid(), pid()];
      L = Array.from({ length: cols * rows }, (_, i) => {
        const c = i % cols, r = Math.floor(i / cols);
        return slot(x0 + c * (w + gap), y0 + r * (hh + gap), w, hh, i % 2 ? 'after' : 'before', ids[k === 'four' ? r : 0]);
      });
    }
    L = add(L, L.length === 1);
    pickShots(L.map((l) => l.id));
  };

  /** 写真を順番に選ぶ（ペアなら術前 → 術後） */
  function pickShots(ids: string[]) {
    const id = ids.find((i) => ed.layer(i));
    const l = ed.layer(id ?? null);
    if (l?.kind !== 'photo') return;
    const role = l.role === 'before' ? '術前の写真' : l.role === 'after' ? '術後の写真' : '写真';
    const rest = ids.slice(ids.indexOf(l.id) + 1);
    const s = sheet(el, `${role}を選ぶ`, ed.shots.length
      ? `<div class="mn-grid"></div>${rest.length ? '<button class="mn-btn" data-skip>あとで選ぶ</button>' : ''}`
      : '<p class="mn-p">選べる写真がまだありません。先に患者の写真を読み込んでから、この画面を開いてください。写真の枠はそのまま残ります。</p>');
    const g = s.el.querySelector('.mn-grid');
    ed.shots.forEach((q) => {
      const b = h(`<button class="mn-pick ${q.id === l.shotId ? 'on' : ''}"><span></span><small>${esc(q.label)}</small></button>`);
      b.firstElementChild!.append(copyThumb(q.thumb));
      b.onclick = () => {
        s.remove();
        // 別の写真になるので、手で動かした分は外す
        ed.edit((p) => mapLayers(p, new Set([l.id]), (x) => ({ ...(x as PhotoLayer), shotId: q.id, adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 } })));
        if (rest.length) pickShots(rest);
      };
      g?.append(b);
    });
    const sk = s.el.querySelector<HTMLButtonElement>('[data-skip]');
    if (sk) sk.onclick = () => (s.remove(), pickShots(rest));
  }

  /* ---------- 画像 ---------- */
  const file = $<HTMLInputElement>('input[type="file"]');
  const pickImage = (forPage: boolean, replace?: string) => {
    file.multiple = !forPage && !replace;
    file.value = '';
    file.onchange = () => void useFiles([...(file.files ?? [])], forPage, replace);
    file.click();
  };
  const useFiles = async (fs: File[], forPage = false, replace?: string) => {
    for (const f of fs) {
      try {
        const i = await addImage(f);
        if (!i.saved) toast('この端末に保存できませんでした。画面を閉じると、この画像は消えます');
        if (forPage) ed.edit((p) => ({ ...p, bgImage: { src: i.src, fit: 'cover' } }));
        else if (replace)
          ed.edit((p) => mapLayers(p, new Set([replace]), (l) => {
            if (l.kind !== 'image') return l;
            if (l.clip !== 'none') return { ...l, src: i.src };
            const k = Math.min(l.w / i.w, l.h / i.h);
            return { ...l, src: i.src, w: i.w * k, h: i.h * k, x: l.x + (l.w - i.w * k) / 2, y: l.y + (l.h - i.h * k) / 2 };
          }));
        else {
          const k = Math.min((ed.page.w * 0.5) / i.w, (ed.page.h * 0.5) / i.h);
          add([newLayer('image', { src: i.src, w: i.w * k, h: i.h * k })]);
        }
      } catch {
        toast(`「${f.name}」は画像として読めませんでした`);
      }
    }
  };
  const addLogo = async (id: string) => {
    const l = newLayer('logo', { logoId: id });
    await prepareImages({ ...ed.doc, pages: [{ ...ed.page, layers: [l] }] });
    const img = ctx.logo(id);
    const ar = img ? img.naturalWidth / img.naturalHeight : 3;
    const w = ar >= 1 ? short() * 0.4 : short() * 0.4 * ar;
    // 同梱のロゴは白いので、明るい背景では黒で置く
    const logo: LogoLayerEx = { ...l, w, h: w / ar, color: isLight(ed.page.bg) ? '#111111' : '#ffffff' };
    add([logo]);
  };

  /* ---------- 左の「追加」 ---------- */
  let pop: HTMLElement | null = null;
  const closePop = () => {
    pop?.remove();
    pop = null;
    el.querySelectorAll('.mn-rail .on').forEach((b) => b.classList.remove('on'));
  };
  const MENU: Record<string, { title: string; items: [string, string][]; go(k: string): void }> = {
    photo: {
      title: '症例写真',
      items: [['one', `${ic('page', 26)}<b>1 枚</b>`], ['lr', `${ic('lr', 26)}<b>前後（左右）</b>`], ['tb', `${ic('tb', 26)}<b>前後（上下）</b>`], ['four', `${ic('grid', 26)}<b>前後 2 組（2×2）</b>`]],
      go: addPhotos,
    },
    text: {
      title: '文字',
      items: [['title', '<b class="t1">見出し</b>'], ['body', '<b>本文</b>'], ['list', '<b>✓ の一覧</b>'], ['band', '<b class="t2">帯つき見出し</b>'], ['tate', '<b>縦書き</b>']],
      go: addText,
    },
    shape: {
      title: '図形',
      items: [['rect', `${ic('rect', 26)}<b>四角</b>`], ['round', `${ic('round', 26)}<b>角丸の四角</b>`], ['ellipse', `${ic('ellipse', 26)}<b>丸</b>`], ['line', `${ic('line', 26)}<b>線</b>`], ['arrow', `${ic('arrow', 26)}<b>矢印</b>`], ['chevron', `${ic('chevron', 26)}<b>山かっこ（›）</b>`]],
      go: addShape,
    },
    logo: {
      title: 'ロゴ',
      items: LOGO_SHAPES.map((s) => [s.id, `<span class="mn-lg"><img src="${import.meta.env.BASE_URL}logos/${s.file}" alt=""></span><b>${s.label}</b>`]),
      go: (k) => void addLogo(k),
    },
  };
  $('.mn-rail').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-add]');
    if (!b) return;
    const k = b.dataset.add!;
    const was = pop?.dataset.k;
    closePop();
    if (was === k) return;
    stage.endText();
    if (k === 'image') return pickImage(false);
    if (k === 'tpl') return templates();
    const m = MENU[k];
    b.classList.add('on');
    pop = h(`<div class="mn-pop" data-k="${k}" role="menu" aria-label="${m.title}を追加"><b class="mn-pop-h">${m.title}</b>${m.items.map(([i, t]) => `<button role="menuitem" data-i="${i}">${t}</button>`).join('')}</div>`);
    pop.onclick = (ev) => {
      const i = (ev.target as Element).closest<HTMLElement>('[data-i]');
      if (!i) return;
      closePop();
      m.go(i.dataset.i!);
    };
    el.append(pop);
    const r = b.getBoundingClientRect();
    pop.style.left = `${r.right + 6}px`;
    pop.style.top = `${Math.max(60, Math.min(r.top, window.innerHeight - pop.offsetHeight - 12))}px`;
  });
  el.addEventListener('pointerdown', (e) => {
    if (pop && !(e.target as Element).closest('.mn-pop, .mn-rail')) closePop();
  }, true);

  /* ---------- マイテンプレート ---------- */
  const templates = () => {
    const s = sheet(el, 'マイテンプレート', `<div class="mn-tpls"></div>
      <div class="mn-save"><input type="text" value="${esc(ed.doc.name || '')}" placeholder="テンプレートの名前" aria-label="テンプレートの名前"><button class="mn-btn pri" data-save>今の作品を保存</button></div>
      <p class="mn-note">${ic('lock', 14)}この端末に保存します。症例写真・明るさ・色味は入りません（配置・文字・図形だけ）。</p>`);
    const box = s.el.querySelector<HTMLElement>('.mn-tpls')!;
    const list = () => {
      const T = listTemplates();
      box.replaceChildren(...(T.length ? [] : [h('<p class="mn-p">まだありません。今の作品の配置を、次からの型として保存できます。</p>')]));
      T.forEach((t) => {
        const r = h(`<div class="mn-tpl"><span class="mn-th"></span><div><b>${esc(t.name)}</b><small>${t.doc.pages.length} ページ・${t.doc.pages[0].w}×${t.doc.pages[0].h}</small>
          <div class="mn-chips"><button class="mn-chip" data-x="use">これで作る</button><button class="mn-chip" data-x="add">ページに足す</button><button class="mn-ib sm" data-x="del" aria-label="「${esc(t.name)}」を削除">${ic('trash', 18)}</button></div></div></div>`);
        const p0 = t.doc.pages[0];
        void prepareImages(t.doc).then(() => r.firstElementChild!.append(renderPage(p0, ctx, { scale: 160 / Math.max(p0.w, p0.h), pages: t.doc.pages })));
        r.onclick = async (e) => {
          const x = (e.target as Element).closest<HTMLElement>('[data-x]')?.dataset.x;
          if (!x) return;
          e.stopPropagation();
          if (x === 'del') {
            if (await ask(el, { title: 'テンプレートを削除', text: `「${t.name}」を削除します。元には戻せません。`, ok: '削除する' })) {
              removeTemplate(t.id);
              list();
            }
            return;
          }
          s.remove();
          const pages = t.doc.pages.map(copyPage);
          ed.sel = new Set();
          if (x === 'add') {
            const at = ed.doc.pages.length;
            ed.pi = at;
            ed.setDoc({ ...ed.doc, pages: [...ed.doc.pages, ...pages] });
          } else {
            const next = carryShots(ed.doc.pages, pages);
            ed.pi = 0;
            ed.setDoc({ ...ed.doc, pages: next });
            toast(`「${t.name}」に置きかえました`, { undo: undoThis() });
          }
        };
        box.append(r);
      });
    };
    list();
    s.el.querySelector<HTMLButtonElement>('[data-save]')!.onclick = () => {
      const i = s.el.querySelector<HTMLInputElement>('.mn-save input')!;
      const name = i.value.trim() || `テンプレート ${listTemplates().length + 1}`;
      if (!saveTemplate(name, ed.doc)) return toast('保存できませんでした。使わないテンプレートを削除してから、もう一度お試しください');
      list();
      toast(`「${name}」を保存しました`);
    };
  };

  /* ---------- 複製・削除・コピー ---------- */
  const paste = (L: Layer[], shift: boolean) => {
    const d = shift ? Math.round(short() * 0.03) : 0;
    add(freshIds(L).map((l) => moveBy({ ...l, locked: false }, d, d)), false);
  };
  const duplicate = () => ed.sel.size && paste(ed.selected, true);
  const remove = () => {
    const ids = new Set(ed.selected.filter((l) => !l.locked).map((l) => l.id));
    if (!ids.size) return ed.sel.size ? toast('ロックしているものは削除できません') : undefined;
    ed.sel = new Set();
    ed.crop = null;
    ed.edit((p) => ({ ...p, layers: p.layers.filter((l) => !ids.has(l.id)) }));
  };
  let clip: { L: Layer[]; page: string } | null = null;

  const panel = makePanel(ed, $('.mn-panel'), {
    pickPhoto: (id) => pickShots([id]),
    pickImage,
    duplicate: () => void duplicate(),
    remove: () => void remove(),
    startText: stage.startText,
    toast: (m) => toast(m),
  });
  makeLayers(ed, $('.mn-ll'));

  /* ---------- ページの帯 ---------- */
  const strip = $('.mn-pages');
  let thumbs = new WeakMap<Page, HTMLCanvasElement>();
  const thumb = (p: Page) => {
    let c = thumbs.get(p);
    if (!c) {
      c = renderPage(p, ctx, { scale: (64 * Math.min(2, devicePixelRatio || 1)) / p.h, pages: ed.doc.pages });
      thumbs.set(p, c);
    }
    return c;
  };
  const pagesNow = () => {
    const n = ed.doc.pages.length;
    const keep = strip.scrollLeft;
    strip.replaceChildren(
      ...ed.doc.pages.map((p, i) => {
        const b = h(`<button class="mn-pg ${i === ed.pi ? 'on' : ''}" data-pg="${i}" aria-label="${i + 1} ページ目" ${i === ed.pi ? 'aria-current="page"' : ''}><small>${i + 1}</small></button>`);
        b.prepend(thumb(p));
        return b;
      }),
      h(`<button class="mn-pg add" data-pa="add" aria-label="ページを追加">${ic('plus')}<small>追加</small></button>`),
      h(`<div class="mn-pa"><b>${ed.pi + 1} / ${n} ページ</b><span><button class="mn-ib sm" data-pa="left" aria-label="ページを前へ" title="ページを前へ" ${ed.pi ? '' : 'disabled'}>${ic('left', 18)}</button><button class="mn-ib sm" data-pa="right" aria-label="ページを後ろへ" title="ページを後ろへ" ${ed.pi < n - 1 ? '' : 'disabled'}>${ic('right', 18)}</button>
        <button class="mn-ib sm" data-pa="dup" aria-label="このページを複製" title="このページを複製">${ic('copy', 18)}</button><button class="mn-ib sm" data-pa="del" aria-label="このページを削除" title="このページを削除" ${n > 1 ? '' : 'disabled'}>${ic('trash', 18)}</button></span></div>`),
    );
    strip.scrollLeft = keep;
    strip.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  strip.addEventListener('click', (e) => {
    const t = e.target as Element;
    const g = t.closest<HTMLElement>('[data-pg]');
    stage.endText();
    if (g) return ed.goPage(Number(g.dataset.pg));
    const a = t.closest<HTMLElement>('[data-pa]')?.dataset.pa;
    if (!a) return;
    const P = [...ed.doc.pages];
    const i = ed.pi;
    let to = i;
    if (a === 'add') P.splice((to = i + 1), 0, { ...newPage(ed.page.w, ed.page.h), bg: ed.page.bg });
    else if (a === 'dup') P.splice((to = i + 1), 0, copyPage(ed.page));
    else if (a === 'del') {
      P.splice(i, 1);
      to = Math.min(i, P.length - 1);
    } else P.splice((to = i + (a === 'left' ? -1 : 1)), 0, P.splice(i, 1)[0]);
    ed.sel = new Set();
    ed.crop = null;
    ed.pi = to;
    ed.setDoc({ ...ed.doc, pages: P });
    if (a === 'del') toast(`${i + 1} ページ目を削除しました`, { undo: undoThis() });
  });

  /* ---------- 上のバー ---------- */
  const out = (): Doc => ({ ...ed.doc, updatedAt: new Date().toISOString() });
  const layoutUi = () => {
    el.classList.toggle('noside', !ui.side);
    el.classList.toggle('nolayers', !ui.layers);
    $('[data-do="side"]').setAttribute('aria-pressed', String(ui.side));
    $('[data-do="layers"]').setAttribute('aria-expanded', String(ui.layers));
    try {
      localStorage.setItem(SIDE_KEY, JSON.stringify(ui));
    } catch {
      /* 覚えられなくても動く */
    }
  };
  const run: Record<string, () => void> = {
    undo: () => ed.undo(),
    redo: () => ed.redo(),
    zin: () => stage.zoomBy(1.25),
    zout: () => stage.zoomBy(0.8),
    fit: () => stage.fit(),
    multi: () => {
      ed.multi = !ed.multi;
      ed.emit('view');
    },
    side: () => ((ui.side = !ui.side), layoutUi()),
    layers: () => ((ui.layers = !ui.layers), layoutUi()),
    exit: () => {
      ed.commit();
      destroy();
      opts.onExit(out());
    },
    export: () => void doExport(),
  };
  const doExport = async () => {
    ed.commit();
    if (!ed.doc.pages.some((p) => p.layers.some((l) => !l.hidden))) return toast('まだ何も置いていません');
    if (ed.needsWarning) {
      const ok = await ask(el, {
        title: '写真の明るさ・色味を変えています',
        text: '医療広告ガイドライン上、加工と見なされることがあります。この確認は、この作品では一度だけ出ます。',
        ok: '分かりました・書き出す', cancel: '戻って直す',
      });
      ed.markWarned();
      if (!ok) return;
    }
    await prepareImages(ed.doc);
    opts.onExport(out());
  };
  el.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-do]');
    if (!b) return;
    stage.endText();
    run[b.dataset.do!]();
  });

  /* ---------- キーボード ---------- */
  const key = (e: KeyboardEvent) => {
    if (!el.isConnected) return destroy();
    const t = e.target as HTMLElement;
    const typing = t.matches?.('textarea, select, input:not([type="range"]):not([type="checkbox"]):not([type="color"])');
    if (e.isComposing || el.querySelector('.mn-over')) {
      if (e.key === 'Escape' && !e.isComposing) (el.querySelector('.mn-over [data-close]') as HTMLElement | null)?.click();
      return;
    }
    const cmd = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (typing) return;
    const done = () => e.preventDefault();
    if (cmd && k === 'z') return done(), e.shiftKey ? ed.redo() : ed.undo();
    if (cmd && k === 'y') return done(), ed.redo();
    if (cmd && k === 'd') return done(), void duplicate();
    if (cmd && k === 'a') return done(), ed.select(ed.page.layers.filter((l) => !l.locked && !l.hidden).map((l) => l.id));
    if (cmd && k === 'g') {
      done();
      const b = $(`.mn-panel [data-a="${e.shiftKey ? 'ungroup' : 'group'}"]`);
      return b?.click();
    }
    if (cmd && k === 'c' && ed.sel.size) return void (clip = { L: ed.selected, page: ed.page.id });
    if (cmd && k === 'v' && clip) return done(), paste(clip.L, clip.page === ed.page.id);
    if (cmd && (k === '=' || k === '+' || k === ';')) return done(), stage.zoomBy(1.25);
    if (cmd && k === '-') return done(), stage.zoomBy(0.8);
    if (cmd && k === '0') return done(), stage.fit();
    if (cmd) return;
    if (k === 'escape') {
      closePop();
      if (ed.crop) {
        ed.crop = null;
        return ed.emit('view');
      }
      return ed.select([]);
    }
    if ((k === 'delete' || k === 'backspace') && ed.sel.size) return done(), void remove();
    const one = ed.sel.size === 1 ? ed.selected[0] : null;
    if (k === 'enter' && one?.kind === 'text' && t.tagName !== 'BUTTON') return done(), stage.startText(one.id);
    const arrow: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    const a = arrow[k];
    if (a && ed.sel.size && t.tagName !== 'INPUT') {
      done();
      const n = e.shiftKey ? 10 : 1;
      ed.editSel((l) => (l.locked ? l : moveBy(l, a[0] * n, a[1] * n)), true);
      ed.commitSoon();
    }
  };
  window.addEventListener('keydown', key);

  /* ---------- まとめて更新 ---------- */
  let ptimer = 0;
  const bar = () => {
    $<HTMLButtonElement>('[data-do="undo"]').disabled = !ed.canUndo;
    $<HTMLButtonElement>('[data-do="redo"]').disabled = !ed.canRedo;
    $('[data-do="multi"]').setAttribute('aria-pressed', String(ed.multi));
    $('.mn-title small').textContent = ed.doc.name || `${ed.page.w}×${ed.page.h}`;
    $('.mn-lh small').textContent = String(ed.page.layers.length);
  };
  ed.on((c) => {
    if (c === 'live') return void ($<HTMLButtonElement>('[data-do="undo"]').disabled = !ed.canUndo);
    bar();
    if (c === 'sel') pagesNow();
    if (c === 'commit') {
      clearTimeout(ptimer);
      ptimer = window.setTimeout(pagesNow, 120);
    }
  });
  const offReady = onImageReady(() => {
    thumbs = new WeakMap();
    stage.repaint();
    clearTimeout(ptimer);
    ptimer = window.setTimeout(pagesNow, 60);
  });
  // 書体があとから読み込まれたときも描き直す
  void document.fonts?.ready.then(() => el.isConnected && stage.repaint());

  // 画像ファイルを落として足す
  el.addEventListener('dragover', (e) => e.preventDefault());
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    const fs = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (fs.length) void useFiles(fs);
  });

  let dead = false;
  function destroy() {
    if (dead) return;
    dead = true;
    window.removeEventListener('keydown', key);
    clearTimeout(ptimer);
    offReady();
    panel.destroy();
    stage.destroy();
  }
  layoutUi();
  bar();
  pagesNow();
  stage.fit();
}
