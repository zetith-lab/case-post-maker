/** ③ 画面の状態（作品・選択・取り消し）。作品はイミュータブルなので、丸ごと積むだけで取り消せる */
import type { Doc, Layer, Page, PhotoLayer, RenderCtx } from '../doc/types';
import { clamp, docToneUsed, evenPairs, followSize, mapLayers, mapPage } from './ops';

/** round = 撮影回（写真選びを期間ごとに分ける見出し。同じ文字なら同じ回）、angle = 向きの名前。どちらも無くてよい */
export interface ShotChoice { id: string; label: string; thumb: HTMLCanvasElement; round?: string; angle?: string }
/** live = 途中（ドラッグ中など）、commit = 1 手ぶん終わった、sel = 選択が変わった、view = 表示だけ */
export type Change = 'live' | 'commit' | 'sel' | 'view';
interface Snap { doc: Doc; pi: number; sel: string[] }
const MAX_HIST = 200;

export class Ed {
  doc: Doc;
  pi = 0;
  sel = new Set<string>();
  /** 前後ペアの片方を直したら、もう片方も同じように直す */
  link = true;
  /** 指で複数選ぶ（Shift を押しているのと同じ） */
  multi = false;
  /** 枠の中で写真を動かしているレイヤー */
  crop: string | null = null;
  /** その場で打ち直している文字レイヤー */
  editing: string | null = null;
  private hist: Snap[];
  private hi = 0;
  private subs: ((c: Change) => void)[] = [];
  private timer = 0;

  constructor(doc: Doc, readonly ctx: RenderCtx, readonly shots: ShotChoice[]) {
    this.doc = evenPairs(doc);
    this.hist = [{ doc: this.doc, pi: 0, sel: [] }];
  }
  on(f: (c: Change) => void) {
    this.subs.push(f);
  }
  emit(c: Change) {
    this.subs.forEach((f) => f(c));
  }
  get page(): Page {
    return this.doc.pages[this.pi];
  }
  get selected(): Layer[] {
    return this.page.layers.filter((l) => this.sel.has(l.id));
  }
  layer(id: string | null): Layer | undefined {
    return id ? this.page.layers.find((l) => l.id === id) : undefined;
  }

  /* ---------- 変更 ---------- */
  setDoc(d: Doc, live = false) {
    this.doc = d;
    if (live) this.emit('live');
    else this.commit();
  }
  /** 今のページを直す。live = まだ 1 手として積まない */
  edit(f: (p: Page) => Page, live = false) {
    this.setDoc(mapPage(this.doc, this.pi, f), live);
  }
  editSel(f: (l: Layer) => Layer, live = false) {
    this.put(this.doc, this.sel, f, live);
  }
  /** from の作品から計算し直す（ドラッグ中は始めたときの作品を渡す）。link のとき、ペアの相手の枠の大きさもそろえる */
  put(from: Doc, ids: Set<string>, f: (l: Layer) => Layer, live = false) {
    const now = mapPage(from, this.pi, (p) => mapLayers(p, ids, f));
    this.setDoc(this.link ? followSize(from, now, ids) : now, live);
  }
  commit() {
    clearTimeout(this.timer);
    this.timer = 0;
    this.doc = evenPairs(this.doc);
    const now = this.hist[this.hi];
    if (now.doc !== this.doc) {
      this.hist.splice(this.hi + 1);
      this.hist.push({ doc: this.doc, pi: this.pi, sel: [...this.sel] });
      if (this.hist.length > MAX_HIST) this.hist.shift();
      this.hi = this.hist.length - 1;
    }
    this.emit('commit');
  }
  /** 矢印キーの連打などを 1 手にまとめる */
  commitSoon() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.commit(), 500);
  }
  get canUndo() {
    return this.hi > 0 || this.hist[this.hi].doc !== this.doc;
  }
  get canRedo() {
    return this.hi < this.hist.length - 1;
  }
  undo() {
    if (this.hist[this.hi].doc !== this.doc) this.commit();
    if (this.hi > 0) this.restore(this.hi - 1, this.hist[this.hi].pi);
  }
  redo() {
    if (this.canRedo) this.restore(this.hi + 1, this.hist[this.hi + 1].pi);
  }
  private restore(i: number, pi: number) {
    const warned = this.doc.toneWarned;
    this.hi = i;
    const s = this.hist[i];
    // 注意を出した事実は取り消しで戻さない（一度だけ出すため）
    if (warned && !s.doc.toneWarned) s.doc = { ...s.doc, toneWarned: true };
    this.doc = s.doc;
    this.pi = clamp(pi, 0, this.doc.pages.length - 1);
    this.crop = null;
    const alive = new Set(this.page.layers.map((l) => l.id));
    const keep = [...this.sel].filter((x) => alive.has(x));
    this.sel = new Set(keep.length ? keep : s.sel.filter((x) => alive.has(x)));
    this.emit('commit');
  }
  /** 加工の注意を出した印。取り消しの 1 手にはしない */
  markWarned() {
    this.doc = { ...this.doc, toneWarned: true };
    this.hist[this.hi] = { ...this.hist[this.hi], doc: this.doc };
  }
  get needsWarning() {
    return !this.doc.toneWarned && docToneUsed(this.doc);
  }

  /* ---------- 選択 ---------- */
  select(ids: Iterable<string>) {
    this.sel = new Set(ids);
    if (this.crop && !(this.sel.size === 1 && this.sel.has(this.crop))) this.crop = null;
    this.emit('sel');
  }
  /** まとめたレイヤーは、1 つ選ぶと全部選ぶ */
  withGroup(id: string): string[] {
    const g = this.layer(id)?.groupId;
    return g ? this.page.layers.filter((l) => l.groupId === g).map((l) => l.id) : [id];
  }
  toggle(ids: string[]) {
    const s = new Set(this.sel);
    const on = ids.every((i) => s.has(i));
    ids.forEach((i) => (on ? s.delete(i) : s.add(i)));
    this.select(s);
  }
  goPage(i: number) {
    this.pi = clamp(i, 0, this.doc.pages.length - 1);
    this.crop = null;
    this.sel = new Set();
    this.emit('sel');
  }

  /* ---------- 写真 ---------- */
  /**
   * 写真の設定を変える。前後ペアは、
   * - 明るさ・色味・色合わせ: いつも同じ値
   * - 位置・大きさ・傾き: link のとき、変わった分だけ同じように動かす（枠の大きさは put で）
   * - ぼかし・背景・枠・ラベルの形: link のとき同じ値（ラベルの文字はそれぞれ）
   * 相手は別のページにいることもある（1 枚ずつの書き出し）ので、作品全体から探す。
   */
  editPhoto(ids: Iterable<string>, f: (l: PhotoLayer) => PhotoLayer, live = false) {
    let pages = this.doc.pages;
    for (const id of ids) {
      const a = pages[this.pi].layers.find((l) => l.id === id);
      if (!a || a.kind !== 'photo') continue;
      const b = f(a);
      const one = (l: Layer): Layer => {
        if (l.id === id) return b;
        if (l.kind !== 'photo' || !a.pairId || l.pairId !== a.pairId) return l;
        const m: PhotoLayer = { ...l, tone: b.tone, colorMatch: b.colorMatch };
        if (!this.link) return m;
        if (a.adjust !== b.adjust) {
          m.adjust = {
            zoom: clamp((l.adjust.zoom * b.adjust.zoom) / (a.adjust.zoom || 1), 0.3, 6),
            dx: l.adjust.dx + b.adjust.dx - a.adjust.dx,
            dy: l.adjust.dy + b.adjust.dy - a.adjust.dy,
            rot: l.adjust.rot + b.adjust.rot - a.adjust.rot,
          };
        }
        if (a.blurEyes !== b.blurEyes) m.blurEyes = b.blurEyes;
        if (a.blackBg !== b.blackBg) m.blackBg = b.blackBg;
        if (a.part !== b.part) m.part = b.part;
        if (a.radius !== b.radius) m.radius = b.radius;
        if (a.border !== b.border) m.border = b.border;
        if (a.label !== b.label)
          m.label = b.label ? { ...b.label, text: l.label?.text ?? (l.role === 'before' ? 'BEFORE' : 'AFTER') } : null;
        return m;
      };
      pages = pages.map((p) => (p.layers.some((l) => l.id === id || (l.kind === 'photo' && a.pairId && l.pairId === a.pairId)) ? { ...p, layers: p.layers.map(one) } : p));
    }
    this.setDoc({ ...this.doc, pages }, live);
  }
}
