/** どこから始めるか（白紙・テンプレート・② の作品の続き・複数の症例）を、最初の作品にする */
import type { Doc, Layer, PhotoLayer } from '../doc/types';
import { newDoc, newLayer, newPage } from './deps';
import { copyPage, fitText, uid } from './ops';
import { listTemplates } from './templates';

/** 1 症例ぶんの写真。before・after は ctx.photo に渡す shotId（無い側は空の枠になる） */
export interface ManualCase {
  before?: string | null;
  after?: string | null;
  /** 写真の上に入れる言葉（施術名など）。患者の名前は入れないこと */
  title?: string;
}
export type ManualStart =
  /** 白紙。大きさを省くと 1080×1350 */
  | { from: 'blank'; w?: number; h?: number; name?: string }
  /** マイテンプレート。id を省くと、白紙の上に選ぶ画面を出す */
  | { from: 'template'; id?: string }
  /** ② で作った作品や、保存した作品の続き。渡した作品そのものは書き換えない */
  | { from: 'doc'; doc: Doc }
  /** 複数の症例を並べる。1 ページに 4 件まで。多ければページを足す */
  | { from: 'cases'; cases: ManualCase[]; w?: number; h?: number; name?: string };

const PER_PAGE = 4;

export const photoLabel = (t: string): PhotoLayer['label'] => ({ text: t, style: 'corner', pos: 'bl', size: 3.4, color: '#ffffff', bandColor: '#111111' });

/** 症例を、写真がいちばん大きく入る並べ方で 1 ページに置く（1 枚の縦横比は 4:5） */
function casePage(cases: ManualCase[], W: number, H: number) {
  const s = Math.min(W, H) / 1080;
  const gap = Math.round(12 * s), pad = Math.round(40 * s);
  const cap = cases.some((c) => c.title?.trim()) ? Math.round(64 * s) : 0;
  const fit = (cols: number) => {
    const rows = Math.ceil(cases.length / cols);
    const cw = (W - pad * 2 - gap * 2 * (cols - 1)) / cols, ch = (H - pad * 2 - gap * 2 * (rows - 1)) / rows - cap;
    const w = Math.min((cw - gap) / 2, ch * 0.8);
    return { cols, rows, w, h: w * 1.25 };
  };
  const g = [1, 2].map(fit).reduce((a, b) => (b.w > a.w ? b : a));
  const bw = g.w * 2 + gap, bh = g.h + cap;
  const x0 = (W - bw * g.cols - gap * 2 * (g.cols - 1)) / 2, y0 = (H - bh * g.rows - gap * 2 * (g.rows - 1)) / 2;
  const page = newPage(W, H);
  page.layers = cases.flatMap((c, i): Layer[] => {
    const x = x0 + (i % g.cols) * (bw + gap * 2), y = y0 + Math.floor(i / g.cols) * (bh + gap * 2);
    const pairId = uid();
    const photo = (role: 'before' | 'after') =>
      newLayer('photo', { x: role === 'before' ? x : x + g.w + gap, y: y + cap, w: g.w, h: g.h, role, pairId, shotId: c[role] ?? null, label: photoLabel(role === 'before' ? 'BEFORE' : 'AFTER') });
    const t = c.title?.trim();
    return [...(t ? [fitText(newLayer('text', { text: t, x, y, w: bw, size: 36 * s, align: 'left', lineHeight: 1.4 }))] : []), photo('before'), photo('after')];
  });
  return page;
}

/** pick = テンプレートを選ぶ画面を出す */
export function startDoc(s: ManualStart = { from: 'blank' }): { doc: Doc; pick?: boolean } {
  const named = (doc: Doc, name?: string): Doc => (name ? { ...doc, name } : doc);
  if (s.from === 'doc' && s.doc.pages.length) return { doc: s.doc };
  if (s.from === 'template') {
    const t = listTemplates().find((x) => x.id === s.id);
    if (!t) return { doc: newDoc(newPage(1080, 1350)), pick: true };
    return { doc: { ...newDoc(), name: t.name, pages: t.doc.pages.map(copyPage) } };
  }
  if (s.from === 'cases' && s.cases.length) {
    const pages = [];
    for (let i = 0; i < s.cases.length; i += PER_PAGE) pages.push(casePage(s.cases.slice(i, i + PER_PAGE), s.w ?? 1080, s.h ?? 1350));
    return { doc: named({ ...newDoc(), pages }, s.name) };
  }
  const size: { w?: number; h?: number; name?: string } = s.from === 'blank' || s.from === 'cases' ? s : {};
  return { doc: named(newDoc(newPage(size.w ?? 1080, size.h ?? 1350)), size.name) };
}
