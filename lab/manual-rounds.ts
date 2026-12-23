/**
 * ③ 手動の「並べて配置」「期間ごとの写真選び」の確認ページ（本番のビルドには入らない）。
 * 描いた架空の顔だけを使う。4 つの期間 × 6 つの向き。術後 3M はあおりが無く、術後 1M は正面が 2 枚ある
 */
import { ANGLE_LABEL, ANGLES } from '../src/classify';
import { openManual, type ShotChoice } from '../src/manual';
import type { Doc, RenderCtx } from '../src/doc/types';

const ROUNDS = ['術前', '術直後', '術後 1M', '術後 3M'];
function face(round: number, angle: number, extra: boolean): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 600;
  c.height = 800;
  const g = c.getContext('2d')!;
  g.fillStyle = ['#6f7780', '#7d7468', '#6a7d70', '#6b6f88'][round];
  g.fillRect(0, 0, 600, 800);
  const dx = [0, -50, 50, -110, 110, 0][angle];
  g.fillStyle = extra ? '#f3d9c4' : '#e2b89c';
  g.beginPath();
  g.ellipse(300, 400, 175, 235, 0, 0, 7);
  g.fill();
  g.fillStyle = '#222';
  for (const x of [225, 375]) {
    g.beginPath();
    g.ellipse(x + dx, angle === 5 ? 330 : 375, 30, 12, 0, 0, 7);
    g.fill();
  }
  g.font = '600 54px sans-serif';
  g.textAlign = 'center';
  g.fillText(`${round + 1}-${angle + 1}${extra ? 'b' : ''}`, 300, 560);
  return c;
}
const src: Record<string, HTMLCanvasElement> = {};
const shots: ShotChoice[] = ROUNDS.flatMap((round, r) =>
  ANGLES.flatMap((a, i) => {
    if (r === 3 && a === 'aori') return [];
    return (r === 2 && a === 'front' ? [false, true] : [false]).map((extra) => {
      const id = `${r}-${a}${extra ? '-b' : ''}`;
      src[id] = face(r, i, extra);
      const thumb = document.createElement('canvas');
      thumb.width = 180;
      thumb.height = 240;
      thumb.getContext('2d')!.drawImage(src[id], 0, 0, 180, 240);
      return { id, label: `${round}・${ANGLE_LABEL[a]}`, round, angle: ANGLE_LABEL[a], thumb };
    });
  }),
);
const ctx: RenderCtx = { photo: (id) => (src[id] ? { photo: src[id], analysis: null } : undefined), image: () => undefined, logo: () => undefined };
const w = window as unknown as { last?: Doc };
/** 画面の中身を見る：書き出しを押すと window.last に作品が入る */
openManual({ root: document.querySelector('#app')!, ctx, shots, onExit: (d) => void (w.last = d), onExport: async (d) => void (w.last = d) });
