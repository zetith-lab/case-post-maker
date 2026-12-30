/**
 * ③ 手動: Canva の簡易版の編集画面。入口は openManual だけ。
 *
 * 写真は shotId で参照し、描くたびに ctx から受け取る。小さい画像・ロゴは images.ts の置き場から補う
 * （書き出す側は `manualCtx(ctx)` で包んだ ctx を使い、先に `prepareImages(doc)` を待つ）。
 */
import { backBtn } from '../ui/back';
import './manual.css';
import type { Doc, Layer, Page, PenLayer, PhotoLayer, RenderCtx, TextLayer } from '../doc/types';
import { FONTS, LOGO_SHAPES } from '../finish';
import { missingSources } from '../doc/export';
import { noteLayers } from '../doc/note';
import { clearRenderCache, newLayer, newPage, renderPage } from './deps';
import { pop as popIn, sendButton, shake, toast } from '../ui/motion';
import { openArrange, relabel } from './arrange';
import { ask, esc, h, ic, sheet } from './dom';
import { addedIn, addImage, forgetImages, keepImage, manualCtx, tempIn, useImages, onImageReady, prepareImages } from './images';
import { makeLayers } from './layers';
import { carryShots, copyPage, fitText, freshIds, isLight, mapLayers, moveBy, setArch } from './ops';
import { makePanel } from './panel';
import { makePenBar } from './penbar';
import type { LogoLayerEx } from './panel';
import { fillPicker, newMemo } from './picker';
import { makeStage } from './stage';
import { Ed } from './state';
import type { ShotChoice } from './state';
import { fillPage, GROUPS } from './presets';
import type { Facts } from './presets';
import { photoLabel, startDoc } from './start';
import type { ManualStart } from './start';
import { listTemplates, removeTemplate, saveTemplate } from './templates';

export { manualCtx, prepareImages };
export type { ShotChoice };
export interface ManualOptions {
  /** この中身を ③ の画面に置きかえる（今のアプリの #app） */
  root: HTMLElement;
  /** どこから始めるか。省くと白紙（1080×1350） */
  start?: ManualStart;
  /** 写真の出どころ。start と shots に出てくる shotId をすべて返せること（複数の患者でもよい） */
  ctx: RenderCtx;
  /** 選べる写真（術前・術後など） */
  shots?: ShotChoice[];
  /** 「戻る」。直した作品を渡す */
  onExit(doc: Doc): void;
  /**
   * 「書き出し」。終わったら解決する Promise を返す（ボタンが「保存しました ✓」になる）。
   * 失敗は reject（message をそのまま知らせる）。使う人がやめたときは AbortError で reject（何も知らせない）。
   * 明るさ・色味を使っていれば、この前に一度だけ注意を出し doc.toneWarned を立てる。画像は読み込み済み
   */
  onExport(doc: Doc, o?: { dropbox: boolean }): Promise<void>;
  /** 「Dropbox にも保存する」を出すか。患者フォルダが分かる作品（doc.patientPath あり）のときだけ true を返す */
  canSaveToDropbox?(doc: Doc): boolean;
  /** 作品が変わったとき、今の作品を渡す（開いたときに 1 回、あとは 1 手ごと。続けて変えている間はまとめる） */
  onChange?(doc: Doc): void;
  /** 「画像」に足す、端末の写真以外の選び先。押したら open。選んだ画像は use で返す */
  stock?: { label: string; icon: string; open(use: (f: File) => Promise<void>): void };
  /** 編集データに入っていた画像（キー → data URL） */
  images?: Record<string, string>;
  /** 途中の作業が端末に残っているか。true なら、戻るときに確かめない */
  saved?(): boolean;
  /** 途中保存しても残らない写真の枚数 */
  lost?(doc: Doc): number;
  /** 書き出す前の確認。false なら書き出さない */
  review?(root: HTMLElement, doc: Doc, ctx: RenderCtx, goPage: (i: number) => void): Promise<boolean>;
  /** 患者の術式から分かること。テンプレートの施術名・費用・リスクに入れる */
  facts?: Facts;
  /** 患者を選ばずに始めたとき。テンプレートに写真を自動で入れない（前に開いた患者の写真が混ざらないように） */
  noFill?: boolean;
  /** 「追加」で選べるページのひな形 */
  pages?: { label: string; note: string; make(): Page }[];
  /** 左の列の最後に足すボタン。押したら open。直した作品は set で返す（1 手として積む） */
  helper?: { label: string; icon: string; open(host: HTMLElement, doc: { get(): Doc; set(d: Doc): void }): void };
}

/** 「並べて配置」のアイコン（3 列 × 2 段） */
const ARRANGE_IC = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">${[3, 10, 17].map((x) => [4, 13].map((y) => `<rect x="${x}" y="${y}" width="4.5" height="7" rx="1"/>`).join('')).join('')}</svg>`;
const SIDE_KEY = 'aligne-manual-ui-v1';

/** 設定を下から出す幅（manual.css の @media と同じ） */
const NARROW = '(max-width: 820px)';

export function openManual(opts: ManualOptions): void {
  forgetImages();
  const ctx = manualCtx(opts.ctx);
  const first = startDoc(opts.start);
  const ed = new Ed(first.doc, ctx, opts.shots ?? []);
  if (opts.images) void useImages(opts.images).catch((e) => (console.error(e), toast('入っていた画像の一部を読めませんでした', { error: true })));
  const ui: { side: boolean; layers: boolean } = { side: true, layers: true };
  try {
    Object.assign(ui, JSON.parse(localStorage.getItem(SIDE_KEY) ?? '{}'));
  } catch {
    /* 既定のまま */
  }

  const el = h(`<div class="mn">
    <header class="mn-top">
      ${backBtn({ attrs: 'data-do="exit"' })}
      <div class="mn-title">カスタム<small></small></div>
      <div class="mn-tools">
        <button class="mn-ib" data-do="undo" aria-label="取り消す" title="取り消す（⌘Z）">${ic('undo')}</button>
        <button class="mn-ib" data-do="redo" aria-label="やり直す" title="やり直す（⇧⌘Z）">${ic('redo')}</button>
        <span class="mn-zoom"><button class="mn-ib s" data-do="zout" aria-label="縮小">${ic('minus', 18)}</button><button class="mn-zv" data-do="fit" title="全体を表示" aria-label="全体を表示"></button><button class="mn-ib s" data-do="zin" aria-label="拡大">${ic('plus', 18)}</button></span>
        <button class="mn-ib" data-do="multi" aria-label="複数を選ぶ" title="複数を選ぶ（Shift を押しながらでも選べます）">${ic('group')}</button>
        <button class="mn-ib" data-do="side" aria-label="右の設定を開く・閉じる" title="右の設定を開く・閉じる">${ic('side')}</button>
      </div>
      <label class="mn-dbx" hidden><input type="checkbox" data-dbx>Dropbox にも保存</label>
      <button class="mn-ok" data-do="export">${ic('share', 18)}書き出し</button>
    </header>
    <nav class="mn-rail" aria-label="追加">
      ${[['photo', 'photos', '写真'], ['text', 'text', 'テキスト'], ['shape', 'shapes', '図形'], ['pen', 'pen', 'ペン'], ['logo', 'logo', 'ロゴ'], ['image', 'plus', '画像'], null, ['tpl', 'layers', 'テンプレ']]
        .map((x) => (x ? `<button data-add="${x[0]}" aria-label="${x[0] === 'tpl' ? 'テンプレートを選ぶ' : x[0] === 'pen' ? 'ペンで描く' : `${x[2]}を追加`}">${ic(x[1], 24)}<span>${x[2]}</span></button>` : '<hr>')).join('')}${opts.helper ? `<button data-do="helper">${ic(opts.helper.icon, 24)}<span>${esc(opts.helper.label)}</span></button>` : ''}
    </nav>
    <main class="mn-main"></main>
    <aside class="mn-side">
      <div class="mn-sh"><i></i><div class="mn-seg" role="group" aria-label="下に出すもの"><button data-do="tabSet" aria-pressed="true">設定</button><button data-do="tabLay" aria-pressed="false">レイヤー</button></div><button class="mn-shx" data-do="shut">閉じる</button></div>
      <div class="mn-panel"></div>
      <section class="mn-layers"><button class="mn-lh" data-do="layers" aria-expanded="true">${ic('layers', 17)}<b>レイヤー</b><small></small>${ic('chev', 14)}</button><div class="mn-ll"></div></section></aside>
    <footer class="mn-pages" aria-label="ページ"></footer>
    <input type="file" accept="image/*" multiple hidden>
  </div>`);
  opts.root.replaceChildren(el);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;

  const stage = makeStage(ed, ctx, {
    zoom: (z) => ($('.mn-zv').textContent = `${Math.round(z * 100)}%`),
    pickPhoto: (id) => pickShots([id]),
    locked: () => toast('ロックしています。レイヤーの一覧で外せます'),
  });
  $('.mn-main').append(stage.el);
  const pen = makePenBar(ed, $('.mn-main'));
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
    pen.stop();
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
  /** 線の初めの色。写真の上や暗いページでは白 */
  const lineColor = () => (isLight(ed.page.bg) && !ed.page.layers.some((l) => l.kind === 'photo') ? '#111111' : '#ffffff');
  const addText = (k: string) => {
    const s = short() / 1080;
    const W = ed.page.w;
    if (k === 'note') {
      const [n, line] = noteLayers(ed.page, '説明を入力', W * 0.36, ed.page.h * 0.42, s, lineColor());
      // 白い帯の説明がもうあれば、帯の透明度をそろえる
      const was = ed.page.layers.filter((l): l is TextLayer => l.kind === 'text' && l.band?.color === n.band!.color).pop();
      const [t] = add([was ? { ...n, band: { ...n.band!, opacity: was.band!.opacity } } : n, line], false);
      return stage.startText(t.id);
    }
    const T: Record<string, Partial<TextLayer>> = {
      text: { text: '文字を入力', size: 64 * s, weight: 700, align: 'center', w: W * 0.7, font: FONTS[1].css, lineHeight: 1.35 },
      list: { text: '鼻尖形成\n鼻翼縮小\n軟骨移植', size: 44 * s, weight: 500, align: 'left', w: W * 0.5, font: FONTS[1].css, bullet: 'check', lineHeight: 1.6 },
      band: { text: '施術内容', size: 48 * s, weight: 700, align: 'center', color: '#ffffff', w: W * 0.4, font: FONTS[1].css, lineHeight: 1.3, band: { color: '#111111', padding: Math.round(16 * s), radius: 0 } },
      tate: { text: '縦書きの文字', size: 64 * s, weight: 500, align: 'left', vertical: true, w: 90 * s, h: 560 * s, font: FONTS[0].css, lineHeight: 1.5 },
    };
    const [l] = add([fitText(newLayer('text', { color: ed.page.bg && !isLight(ed.page.bg) ? '#ffffff' : '#111111', ...T[k] }) as TextLayer)]);
    stage.startText(l.id);
  };
  const addShape = (k: string) => {
    const s = short() / 1080;
    if (k === 'curve') {
      // 前に置いた曲線があれば、同じ見た目にする。初めは、写真の上なら白
      const was = [ed.page, ...ed.doc.pages].flatMap((p) => p.layers.filter((l): l is PenLayer => l.kind === 'pen' && !!l.arch).reverse())[0];
      const look = was
        ? { pen: was.pen, color: was.color, width: was.width, opacity: was.opacity, dash: was.dash, start: was.start, end: was.end }
        : { color: lineColor(), width: Math.max(2, Math.round(6 * s)) };
      const l = { ...newLayer('pen'), ...look, arch: true } as PenLayer;
      add([setArch(l, [{ x: 0, y: 130 * s }, { x: 180 * s, y: 0 }, { x: 360 * s, y: 130 * s }])]);
      return;
    }
    const line = { width: Math.max(2, Math.round(6 * s)), color: '#111111' };
    const base = {
      rect: { shape: 'rect', w: 400 * s, h: 260 * s },
      round: { shape: 'rect', w: 400 * s, h: 260 * s, radius: 32 * s },
      ellipse: { shape: 'ellipse', w: 300 * s, h: 300 * s },
      triangle: { shape: 'triangle', w: 260 * s, h: 220 * s },
      line: { shape: 'line', w: 420 * s, h: 24 * s, fill: null, stroke: { ...line, color: lineColor() } },
      arrow: { shape: 'arrow', w: 420 * s, h: 60 * s, fill: null, stroke: { ...line, color: lineColor() } },
      chevron: { shape: 'chevron', w: 60 * s, h: 120 * s, fill: null, stroke: { ...line, width: 12 * s } },
    }[k] as Parameters<typeof newLayer>[1];
    add([newLayer('shape', base as never)]);
  };
  const addPhotos = (k: string) => {
    if (k === 'arrange') return arrange();
    const { w: W, h: H } = ed.page;
    const gap = Math.round(short() * 0.01);
    const slot = (x: number, y: number, w: number, hh: number, role: PhotoLayer['role'], pairId?: string): Layer =>
      newLayer('photo', { x, y, w, h: hh, role, pairId, label: role === 'single' ? null : photoLabel(role === 'before' ? 'BEFORE' : 'AFTER') } as never);
    const pid = () => Math.random().toString(36).slice(2, 10);
    let L: Layer[];
    if (k === 'one') {
      const w = Math.min(W * 0.7, H * 0.56);
      L = [slot(0, 0, w, w * 1.25, 'single')];
    } else if (k === 'circle') {
      // 丸く切り抜いた写真（正方形の枠を角の半分まで丸める）
      const w = Math.min(W, H) * 0.5;
      L = [{ ...slot(0, 0, w, w, 'single'), radius: w / 2 } as Layer];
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

  /** 好きな列 × 段で並べる・期間と向きで自動で入れる・置いてある写真を並べ直す。どれも取り消し 1 回で戻る */
  const arrange = () =>
    openArrange(el, {
      page: ed.page, selected: ed.sel, shots: ed.shots,
      done: (r) => {
        ed.commit(); // 矢印キーなど、まだ積んでいない操作と混ぜない
        // 選んだままにしない（すぐに 1 枚ずつ動かせるように）
        ed.sel = new Set();
        ed.crop = null;
        if (r.kind === 'move') {
          const to = new Map(r.layers.map((l) => [l.id, l]));
          return ed.edit((p) => ({ ...p, layers: p.layers.map((l) => to.get(l.id) ?? l) }));
        }
        ed.edit((p) => ({ ...p, layers: [...p.layers, ...r.layers] }), r.pick);
        if (r.pick) return pickShots(r.layers.map((l) => l.id), true);
        if (r.missing) toast(`写真が見つからない ${r.missing} か所は、空の枠のままです`);
      },
    });

  const roundOf = (id: string | null) => ed.shots.find((s) => s.id === id)?.round;
  /** 入れた写真の期間に、時期ラベルを合わせる */
  const relabeled = (l: PhotoLayer, was: string | null): PhotoLayer =>
    l.label ? { ...l, label: { ...l.label, text: relabel(l.label.text, roundOf(was), roundOf(l.shotId)) } } : l;
  const memo = newMemo();
  /**
   * 写真を順番に選ぶ（ペアなら術前 → 術後）。
   * whole = 枠を置くところから選び終わるまでを、取り消し 1 回ぶんにまとめる（閉じたときに 1 手として積む）
   */
  function pickShots(ids: string[], whole = false, at = 0) {
    const i = ids.findIndex((x, n) => n >= at && ed.layer(x));
    const l = ed.layer(ids[i] ?? null);
    const end = () => whole && ed.commit();
    if (l?.kind !== 'photo') return void end();
    if (!at) memo.angle = null;
    const role = l.role === 'before' ? '術前の写真' : l.role === 'after' ? '術後の写真' : '写真';
    const more = i + 1 < ids.length;
    const s = sheet(el, `${role}を選ぶ${ids.length > 1 ? `（${i + 1} / ${ids.length}）` : ''}`, ed.shots.length
      ? ''
      : '<p class="mn-p">選べる患者の写真がありません。患者の写真を使うときは、TOP で患者を選んでから始めてください。端末にある写真は、左の「画像」から入れられます。</p>', end);
    if (!ed.shots.length) return;
    const box = s.el.querySelector<HTMLElement>('.mn-sheet')!;
    fillPicker(box, {
      shots: ed.shots, layer: l, memo,
      pick: async (q, b) => {
        if (s.el.dataset.done) return;
        s.el.dataset.done = '1'; // 続けて押しても 1 回だけ
        box.querySelector('.mn-pick.on')?.classList.remove('on');
        b.classList.add('on');
        const ok = h(`<i class="mn-ck">${ic('check', 18)}</i>`);
        b.append(ok);
        popIn(ok);
        if (q.round) memo.open.set(l.role, q.round);
        await new Promise((r) => setTimeout(r, 220));
        if (!s.el.isConnected) return;
        s.remove();
        // 別の写真になるので、手で動かした分は外す
        ed.edit((p) => mapLayers(p, new Set([l.id]), (x) => relabeled({ ...(x as PhotoLayer), shotId: q.id, adjust: { zoom: 1, dx: 0, dy: 0, rot: 0 } }, (x as PhotoLayer).shotId)), whole);
        if (more) pickShots(ids, whole, i + 1);
        else end();
      },
    });
    if (more) {
      const sk = h('<div class="mn-skip"><button class="mn-btn">あとで選ぶ</button></div>');
      (sk.firstElementChild as HTMLElement).onclick = () => (s.remove(), pickShots(ids, whole, i + 1));
      box.append(sk);
    }
  }

  /* ---------- 画像 ---------- */
  const file = $<HTMLInputElement>('input[type="file"]');
  const pickImage = (forPage: boolean, replace?: string) => {
    file.multiple = !forPage && !replace;
    file.value = '';
    file.onchange = () => void useFiles([...(file.files ?? [])], forPage, replace);
    file.click();
  };
  const useFiles = async (fs: File[], forPage = false, replace?: string, keep = false) => {
    for (const f of fs) {
      try {
        const i = await addImage(f);
        // 残せなくても、開いている間は使える
        if (keep) await keepImage(i.src).catch((e) => console.error(e));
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
  const MENU: Record<string, { title: string; items: ([string, string] | null)[]; go(k: string): void }> = {
    photo: {
      title: '症例写真',
      items: [['lr', `${ic('lr', 26)}<b>前後（左右）</b>`], ['tb', `${ic('tb', 26)}<b>前後（上下）</b>`], ['four', `${ic('grid', 26)}<b>前後 2 組（2×2）</b>`], ['arrange', `${ARRANGE_IC}<b>並べて配置</b>`], null, ['one', `${ic('page', 26)}<b>1 枚</b>`], ['circle', `<i class="mn-circ"></i><b>丸い写真</b>`]],
      go: addPhotos,
    },
    text: {
      title: 'テキスト',
      items: [['text', '<b class="t1">テキスト</b>'], ['band', '<b class="t2">帯つき</b>'], ['tate', '<b>縦書き</b>'], null, ['list', '<b>✓ の一覧</b>'], ['note', `${ic('note', 26)}<b>説明と線</b>`]],
      go: addText,
    },
    shape: {
      title: '図形',
      items: [['rect', `${ic('rect', 26)}<b>四角</b>`], ['round', `${ic('round', 26)}<b>角丸の四角</b>`], ['ellipse', `${ic('ellipse', 26)}<b>丸</b>`], ['triangle', `${ic('triangle', 26)}<b>三角</b>`], null, ['line', `${ic('line', 26)}<b>線</b>`], ['arrow', `${ic('arrow', 26)}<b>矢印</b>`], ['curve', `${ic('curve', 26)}<b>曲線</b>`], ['chevron', `${ic('chevron', 26)}<b>山かっこ（›）</b>`]],
      go: addShape,
    },
    ...(opts.stock && {
      image: {
        title: '画像',
        items: [['file', `${ic('image', 26)}<b>端末の写真から</b>`], ['stock', `${ic(opts.stock.icon, 26)}<b>${esc(opts.stock.label)}</b>`]] as [string, string][],
        go: (k: string) => (k === 'file' ? pickImage(false) : opts.stock!.open((f) => useFiles([f], false, undefined, true))),
      },
    }),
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
    if (k === 'pen') return pen.start();
    pen.stop();
    if (k === 'image' && !opts.stock) return pickImage(false);
    if (k === 'tpl') return templates();
    const m = MENU[k];
    b.classList.add('on');
    pop = h(`<div class="mn-pop" data-k="${k}" role="menu" aria-label="${m.title}を追加"><b class="mn-pop-h">${m.title}</b>${m.items.map((x) => (x ? `<button role="menuitem" data-i="${x[0]}">${x[1]}</button>` : '<hr>')).join('')}</div>`);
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

  /* ---------- テンプレート ---------- */
  /** 絵の一覧から選ぶ。start = 作り始めるとき（白紙も選べる） */
  const templates = (start = false) => {
    const empty = ed.doc.pages.every((p) => !p.layers.length && !p.bgImage);
    let addTo = false;
    const s = sheet(el, start ? 'どれから始めますか' : 'テンプレート', `${empty ? '' : `<div class="mn-seg mn-gal-to" role="group" aria-label="選んだあと"><button data-to="0" class="on" aria-pressed="true">今の作品を置きかえる</button><button data-to="1" aria-pressed="false">ページに足す</button></div>`}
      <div class="mn-gal"></div>
      <details class="mn-gal-save" ${start || empty ? 'hidden' : ''}><summary>${ic('chev', 14)}今の作品をテンプレートに保存する</summary><div class="mn-save"><label class="m-float"><input type="text" value="${esc(ed.doc.name || '')}" placeholder=" "><span>テンプレートの名前</span></label><button class="mn-btn pri" data-save>保存</button></div>
      <p class="mn-note">${ic('lock', 14)}この端末に保存します。症例写真・明るさ・色味は入りません（配置・テキスト・図形だけ）。</p></details>`);
    s.el.querySelector('.mn-sheet')!.classList.add('wide');
    s.el.querySelectorAll<HTMLElement>('[data-to]').forEach((b) => (b.onclick = () => {
      addTo = b.dataset.to === '1';
      s.el.querySelectorAll<HTMLElement>('[data-to]').forEach((x) => (x.classList.toggle('on', x === b), x.setAttribute('aria-pressed', String(x === b))));
    }));
    const from = { shots: opts.noFill ? [] : ed.shots, facts: opts.facts };
    const box = s.el.querySelector<HTMLElement>('.mn-gal')!;
    const use = (name: string, made: Page[], own: boolean) => {
      const pages = own ? made.map((p) => fillPage(p, from)) : made;
      s.remove();
      ed.sel = new Set();
      ed.crop = null;
      if (addTo) {
        ed.pi = ed.doc.pages.length;
        return ed.setDoc({ ...ed.doc, pages: [...ed.doc.pages, ...pages] });
      }
      // 初めからある形は、患者の写真を期間と向きで入れてある。空いた枠に、別の期間・向きの写真は入れない
      const next = !own && from.shots.length ? pages : carryShots(ed.doc.pages, pages).map((p, i) => ({
        ...p, layers: p.layers.map((l, j) => (l.kind === 'photo' && l.shotId && !(pages[i].layers[j] as PhotoLayer).shotId ? relabeled(l, null) : l)),
      }));
      ed.pi = 0;
      ed.setDoc({ ...ed.doc, pages: next });
      stage.fit();
      if (!empty) toast(`「${name}」に置きかえました`, { undo: undoThis() });
    };
    /** 絵は、画面を止めないように 1 枚ずつ描く */
    let line = Promise.resolve();
    let gen = 0;
    const paint = (slot: Element, pages: Page[]) => {
      const g = gen;
      line = line.then(async () => {
        await new Promise((r) => setTimeout(r));
        if (!s.el.isConnected || g !== gen) return;
        await prepareImages({ ...ed.doc, pages }).catch((e) => console.error(e));
        const c = pages.map((p) => renderPage(p, ctx, { scale: 340 / Math.max(p.w, p.h), pages }));
        slot.classList.remove('m-skel');
        slot.append(...c);
      }).catch((e) => console.error(e));
    };
    const card = (name: string, note: string, pages: () => Page[], wide = false, del?: () => void) => {
      const r = h(`<div class="mn-gc ${wide ? 'set' : ''}"><button data-go><span class="mn-gp m-skel"></span><b>${esc(name)}</b><small>${esc(note)}</small></button>${del ? `<button class="mn-ib sm" data-x aria-label="「${esc(name)}」を削除">${ic('trash', 18)}</button>` : ''}</div>`);
      const P = pages();
      (r.querySelector('[data-go]') as HTMLElement).onclick = () => use(name, P.map(copyPage), !!del);
      if (del) (r.querySelector('[data-x]') as HTMLElement).onclick = del;
      paint(r.querySelector('.mn-gp')!, del ? P.slice(0, 1) : P);
      return r;
    };
    const list = () => {
      gen++;
      box.replaceChildren();
      const row = (title: string, cards: HTMLElement[]) => {
        const g = h('<div class="mn-gr"></div>');
        g.append(...cards);
        box.append(h(`<h3>${title}</h3>`), g);
      };
      if (start) {
        const b = h(`<button class="mn-blank">${ic('page', 24)}<span><b>白紙から作る</b><small>写真・文字・図形を自由に置く</small></span></button>`);
        b.onclick = () => s.remove();
        box.append(b);
      }
      const T = listTemplates();
      if (T.length)
        row('自分で作った形', T.map((t) => card(t.name, `${t.doc.pages.length} ページ`, () => t.doc.pages, false, async () => {
          if (!(await ask(el, { title: 'テンプレートを削除', text: `「${t.name}」を削除します。元には戻せません。`, ok: '削除する' }))) return;
          removeTemplate(t.id);
          list();
        })));
      GROUPS.forEach((g) => row(g.title, [
        ...(g.set ? [card(`${g.title} ${g.items.length}枚セット`, g.items.map((x) => x.name).join('・'), () => g.items.map((x) => x.make(from)), true)] : []),
        ...g.items.map((x) => card(x.name, x.note, () => [x.make(from)])),
      ]));
    };
    list();
    const save = s.el.querySelector<HTMLButtonElement>('[data-save]')!;
    save.onclick = async () => {
      const i = s.el.querySelector<HTMLInputElement>('.mn-save input')!;
      const name = i.value.trim();
      if (!name) {
        shake(i);
        i.focus();
        return toast('テンプレートの名前を入れてください');
      }
      const n = addedIn(ed.doc).length;
      if (n && !(await ask(el, { title: '足した画像も端末に残ります', text: `「画像」から足した ${n} 枚が、テンプレートと一緒にこの端末に残ります。患者さんの写真が入っているときは、やめて、その画像を外してから保存してください。`, ok: '保存する' }))) return;
      void sendButton(save, async () => {
        if (!(await saveTemplate(name, ed.doc))) throw new Error('full');
        list();
      }).catch(() => toast('保存できませんでした。使わないテンプレートを削除してから、もう一度お試しください', { error: true, ms: 5000 }));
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
    if (a === 'add' && opts.pages) return choosePage();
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

  /** ひな形からページを足す */
  function choosePage() {
    const s = sheet(el, 'ページを追加', '<div class="mn-kinds"></div>');
    const box = s.el.querySelector<HTMLElement>('.mn-kinds')!;
    const kinds = [...opts.pages!, { label: '白紙', note: '何もないページ', make: (): Page => ({ ...newPage(ed.page.w, ed.page.h), bg: ed.page.bg }) }];
    for (const k of kinds) {
      const p = k.make();
      const b = h(`<button><span><b>${esc(k.label)}</b><small>${esc(k.note)}</small></span></button>`);
      b.prepend(renderPage(p, ctx, { scale: 220 / p.h, pages: [p] }));
      b.onclick = () => {
        s.remove();
        const P = [...ed.doc.pages];
        P.splice(ed.pi + 1, 0, p);
        ed.sel = new Set();
        ed.crop = null;
        ed.pi += 1;
        ed.setDoc({ ...ed.doc, pages: P });
        toast(`${ed.pi + 1} ページ目に「${k.label}」を足しました`);
      };
      box.append(b);
    }
  }

  /* ---------- 上のバー ---------- */
  const out = (): Doc => ({ ...ed.doc, updatedAt: new Date().toISOString() });
  const narrow = window.matchMedia(NARROW);
  /** iPad 縦・細い窓: 設定とレイヤーは、選んだときだけ下から出す */
  const low = { open: false, layers: false };
  const layoutUi = () => {
    const open = narrow.matches && low.open;
    el.classList.toggle('open', open);
    $('.mn-side').classList.toggle('lay', low.layers);
    $('[data-do="tabSet"]').setAttribute('aria-pressed', String(!low.layers));
    $('[data-do="tabLay"]').setAttribute('aria-pressed', String(low.layers));
    el.classList.toggle('noside', !ui.side);
    el.classList.toggle('nolayers', !ui.layers);
    $('[data-do="side"]').setAttribute('aria-pressed', String(narrow.matches ? open : ui.side));
    $('[data-do="layers"]').setAttribute('aria-expanded', String(ui.layers));
    try {
      localStorage.setItem(SIDE_KEY, JSON.stringify(ui));
    } catch {
      /* 覚えられなくても動く */
    }
  };
  const setLow = (open: boolean, layers = low.layers) => {
    Object.assign(low, { open, layers: open && layers });
    layoutUi();
  };
  narrow.addEventListener('change', layoutUi);
  // 押した途中で絵の大きさが変わると、動かしているものがずれる。2 回押しの 2 回目も外れる。指を離して少し待ってから出す
  let held = false;
  let lowTimer = 0;
  const hold = () => (held = true);
  const unhold = () => (held = false);
  stage.el.addEventListener('pointerdown', hold, true);
  window.addEventListener('pointerup', unhold);
  window.addEventListener('pointercancel', unhold);
  const lowSoon = () => {
    clearTimeout(lowTimer);
    lowTimer = window.setTimeout(() => (held ? lowSoon() : setLow(ed.sel.size > 0 && !ed.editing)), 320);
  };
  $('.mn-side').addEventListener('click', (e) => {
    if (!(e.target as Element).closest('[data-bg]')) return;
    // レイヤーの一覧で「背景」を押したら、閉じずにページの設定を見せる
    clearTimeout(lowTimer);
    setLow(true, false);
  });
  const head = $('.mn-sh');
  let grab = -1;
  head.addEventListener('pointerdown', (e) => (grab = e.clientY));
  head.addEventListener('pointermove', (e) => {
    if (grab < 0 || e.clientY - grab < 36) return;
    grab = -1;
    setLow(false);
  });
  for (const t of ['pointerup', 'pointercancel']) head.addEventListener(t, () => (grab = -1));

  /** 開いたときか、最後に書き出したときの作品。今の作品がこれと同じなら、戻っても失うものはない */
  let safe = ed.doc;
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
    side: () => {
      clearTimeout(lowTimer);
      if (narrow.matches) return setLow(!low.open, false);
      ui.side = !ui.side;
      layoutUi();
    },
    tabSet: () => setLow(true, false),
    tabLay: () => setLow(true, true),
    shut: () => setLow(false),
    layers: () => ((ui.layers = !ui.layers), layoutUi()),
    exit: () => void (async () => {
      ed.commit();
      // 閉じると作品は残らない。書き出していない変更があるときだけ確かめる
      // 途中保存しているときは、残らない画像があるときだけ
      opts.onChange?.(ed.doc);
      const kept = !!opts.saved?.(), lose = tempIn(ed.doc).length + (opts.lost?.(ed.doc) ?? 0);
      if (ed.doc !== safe && (!kept || lose) && !(await ask(el, {
        title: kept ? '端末の写真・画像は残りません' : '書き出していない変更があります',
        text: kept ? `続きから開けますが、端末から入れた写真・画像 ${lose} 枚は残りません。続きを開いたあとに、入れ直してください。` : '戻ると、この作品の変更は消えて、元には戻せません。',
        ok: kept ? '戻る' : '変更を捨てて戻る', cancel: '編集を続ける', risky: true,
      }))) return;
      destroy();
      opts.onExit(out());
    })(),
    export: () => void doExport(),
    helper: () => {
      pen.stop();
      ed.commit();
      opts.helper?.open(el, { get: () => ed.doc, set: (d) => ed.setDoc(d) });
    },
  };
  const exportBtn = $<HTMLButtonElement>('[data-do="export"]');
  // 患者フォルダが分かる作品だけ「Dropbox にも保存」を出す（選びは端末に覚える）
  const DBX_KEY = 'aligne-manual-dropbox-v1';
  const dbxBox = $<HTMLInputElement>('[data-dbx]');
  const dbxRow = dbxBox.parentElement as HTMLElement;
  dbxBox.checked = localStorage.getItem(DBX_KEY) === '1';
  dbxBox.addEventListener('change', () => localStorage.setItem(DBX_KEY, dbxBox.checked ? '1' : '0'));
  const syncDbx = () => void (dbxRow.hidden = !(opts.canSaveToDropbox?.(ed.doc) ?? false));
  syncDbx();
  const doExport = async () => {
    if (exportBtn.disabled) return;
    ed.commit();
    if (!ed.doc.pages.some((p) => p.layers.some((l) => !l.hidden))) {
      shake(exportBtn);
      return toast('まだ何も置いていません。左の「追加」から置けます');
    }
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
    // 読めていないものは、書き出すと黙って抜けてしまう
    const lost = missingSources(ed.doc, ctx);
    const n = lost.photos.length + lost.images.length + lost.logos.length;
    if (n && !(await ask(el, { title: `読み込めていないものが ${n} 個あります`, text: 'このまま書き出すと、その写真や画像は抜けます。', ok: 'このまま書き出す', cancel: '戻って直す' }))) return;
    if (opts.review && !(await opts.review(el, ed.doc, ctx, (i) => ed.goPage(i)))) return;
    try {
      syncDbx();
      const doc = ed.doc;
      await sendButton(exportBtn, () => opts.onExport(out(), { dropbox: !dbxRow.hidden && dbxBox.checked }));
      safe = doc;
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') exportBtn.classList.remove('m-shake', 'm-invalid');
      else toast((e as Error)?.message || '書き出せませんでした。もう一度お試しください', { error: true, ms: 5000 });
    }
  };
  el.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-do]');
    if (!b) return;
    stage.endText();
    // 書き出し・戻る・設定などを押したら、描くのは終わり
    if (['export', 'exit', 'multi', 'side'].includes(b.dataset.do!)) pen.stop();
    run[b.dataset.do!]();
  });

  /* ---------- キーボード ---------- */
  const key = (e: KeyboardEvent) => {
    if (!el.isConnected) return destroy();
    const t = e.target as HTMLElement;
    const typing = t.matches?.('textarea, select, input:not([type="range"]):not([type="color"])');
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
      if (ed.pen) return pen.stop(true);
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
  const pickKey = () => `${ed.pi}/${ed.editing ?? ''}/${[...ed.sel].join()}`;
  let picked = pickKey();
  const bar = () => {
    $<HTMLButtonElement>('[data-do="undo"]').disabled = !ed.canUndo;
    $<HTMLButtonElement>('[data-do="redo"]').disabled = !ed.canRedo;
    $('[data-do="multi"]').setAttribute('aria-pressed', String(ed.multi));
    $('.mn-title small').textContent = ed.doc.name || `${ed.page.w}×${ed.page.h}`;
    $('.mn-lh small').textContent = String(ed.page.layers.length);
  };
  if (opts.onChange) {
    let timer = 0, told = ed.doc;
    opts.onChange(told);
    ed.on((c) => {
      if (c !== 'commit') return;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        // 画面を閉じたあとと、選び直しただけのときは知らせない
        if (el.isConnected && ed.doc !== told) opts.onChange!((told = ed.doc));
      }, 300);
    });
    // 別のアプリに移ったまま閉じられても残るように、隠れたらすぐ知らせる（打ちかけの文字も入る）
    const hide = () => {
      if (!el.isConnected) return document.removeEventListener('visibilitychange', hide);
      if (document.visibilityState === 'hidden' && ed.doc !== told) opts.onChange!((told = ed.doc));
    };
    document.addEventListener('visibilitychange', hide);
  }
  ed.on((c) => {
    if (c === 'live') return void ($<HTMLButtonElement>('[data-do="undo"]').disabled = !ed.canUndo);
    bar();
    const k = pickKey();
    if (k !== picked) {
      picked = k;
      // 打っている間は、キーボードと重ならないようにすぐ閉じる
      if (ed.editing) setLow(false);
      lowSoon();
    }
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
    window.removeEventListener('pointerup', unhold);
    window.removeEventListener('pointercancel', unhold);
    narrow.removeEventListener('change', layoutUi);
    clearTimeout(ptimer);
    clearTimeout(lowTimer);
    offReady();
    clearRenderCache(); // 患者の写真を覚えたままにしない
    panel.destroy();
    stage.destroy();
  }
  layoutUi();
  bar();
  pagesNow();
  stage.fit();
  if (first.pick) templates(true);
}
