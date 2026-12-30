/**
 * シンプルの「組み合わせ・並べ方・すき間・大きさ」。
 * どれも型（CaseType）の写真欄の並びとして表すので、院のテンプレも、画面で変えた形も、同じ仕組みで作品になる。
 */
import type { Angle } from '../classify';
import type { CaseType, CaseTypeSlot } from '../doc/types';

export type Combo = 'pair' | 'before2' | 'after2' | 'two' | 'free';
/** split = 1 枚ずつ、lr = 左右で 1 枚、tb = 上下で 1 枚 */
export type Lay = 'split' | 'lr' | 'tb';
export interface Recipe {
  combo: Combo;
  /** 写真の枚数 */
  n: number;
  lay: Lay;
  gap: number;
  /** すき間の色（null = 透明） */
  color: string | null;
  /** 書き出す 1 枚の大きさ */
  w: number;
  h: number;
}
export const COMBOS: [Combo, string][] = [['pair', '前・後'], ['before2', '術前2'], ['after2', '術後2'], ['two', '2組'], ['free', '自由']];
export const LAYS: [Lay, string][] = [['split', '1枚ずつ'], ['lr', '左右で1枚'], ['tb', '上下で1枚']];
export const FREE_N = [1, 3, 4, 5, 6];
export const SIZES: [string, number, number][] = [['4:5', 1080, 1350], ['3:4', 1080, 1440], ['1:1', 1080, 1080], ['4:3', 1080, 810], ['2:1', 1080, 540], ['9:16', 1080, 1920]];
export const sizeOf = (w: number, h: number) => SIZES.find(([, a, b]) => Math.abs(a / b - w / h) < 0.012)?.[0] ?? '';
export const MIN_SIDE = 200, MAX_SIDE = 4000;

/** 今の型がどの組み合わせ・並べ方か */
export function recipeOf(t: CaseType): Recipe {
  const s = t.slots, n = s.length;
  const roles = s.map((x) => x.role).join();
  const combo: Combo =
    n === 2 && roles === 'before,after' ? 'pair' : n === 2 && roles === 'before,before' ? 'before2' : n === 2 && roles === 'after,after' ? 'after2'
      : roles === 'before,after,before,after' && s[0].pairId !== s[2].pairId ? 'two' : 'free';
  const lay: Lay = t.arrangement === 'split' ? 'split' : n > 1 && s[1].x <= s[0].x ? 'tb' : 'lr';
  return { combo, n, lay, gap: t.gap?.size ?? 0, color: t.gap ? t.gap.color : '#ffffff', w: t.w, h: t.h };
}

/** 写真欄の役目。a0・a1 は入れる向き（前・後は型の向きを順に使うので決めない） */
export function cellsFor(combo: Combo, n: number, a0: Angle, a1: Angle, part: CaseTypeSlot['part']): Omit<CaseTypeSlot, 'x' | 'y' | 'w' | 'h'>[] {
  const c = (role: 'before' | 'after', pairId: string, angleHint?: Angle) => ({ role, pairId, ...(angleHint ? { angleHint } : {}), ...(part ? { part } : {}) });
  if (combo === 'pair') return [c('before', 'p1'), c('after', 'p1')];
  if (combo === 'two') return [c('before', 'p1', a0), c('after', 'p1', a0), c('before', 'p2', a1), c('after', 'p2', a1)];
  if (combo === 'free') return Array.from({ length: n }, (_, i) => c(i ? 'after' : 'before', 'p1', a0)); // 同じ組にして、大きさをそろえる
  const r = combo === 'before2' ? 'before' : 'after';
  return [c(r, 'p1', a0), c(r, 'p2', a1)];
}

/** 並べ方・すき間・大きさから、写真欄の位置を決める。すき間は写真を縮めて作り、全体の大きさは変えない */
export function layOut(t: CaseType, cells: Omit<CaseTypeSlot, 'x' | 'y' | 'w' | 'h'>[], r: Recipe): CaseType {
  const w = Math.round(r.w), h = Math.round(r.h), n = cells.length;
  const gap = r.lay === 'split' ? 0 : Math.min(r.gap, Math.floor(Math.min(w, h) / 6));
  // 2 組は 1 組を 1 行（上下なら 1 列）に、自由は 3 枚まで 1 行、4 枚からは 2 行
  const long = r.combo === 'two' ? 2 : n <= 3 ? n : Math.ceil(n / 2);
  const cross = Math.ceil(n / long);
  const [cols, rows] = r.lay === 'tb' ? [cross, long] : [long, cross];
  const edge = (i: number, k: number, all: number) => Math.round((i * (all + gap)) / k);
  const slots = cells.map((c, i): CaseTypeSlot => {
    if (r.lay === 'split') return { ...c, x: 0, y: 0, w, h };
    const [col, row] = r.lay === 'tb' ? [Math.floor(i / long), i % long] : [i % long, Math.floor(i / long)];
    // 最後の行（列）に空きがあれば、写真を広げて埋める
    const last = n - (cross - 1) * long;
    const cs = r.lay === 'tb' || row < cross - 1 ? cols : last, rs = r.lay === 'tb' && col === cross - 1 ? last : rows;
    const x = edge(col, cs, w), y = edge(row, rs, h);
    return { ...c, x, y, w: edge(col + 1, cs, w) - gap - x, h: edge(row + 1, rs, h) - gap - y };
  });
  const { gap: _, ...rest } = t;
  return { ...rest, w, h, arrangement: r.lay === 'split' ? 'split' : 'one', slots, gap: { size: r.gap, color: r.color } };
}

const COMBO_NAME: Record<Combo, string> = { pair: '前後', before2: '術前2枚', after2: '術後2枚', two: '前後2組', free: '組み合わせ' };
/** 画面で形を変えたときの名前（保存するフォルダの名前にも使うので、半角の : は使わない） */
export function nameOf(t: CaseType): string {
  const r = recipeOf(t);
  return `${COMBO_NAME[r.combo]}（${sizeOf(r.w, r.h).replace(':', '：') || `${r.w}×${r.h}`}）`;
}
