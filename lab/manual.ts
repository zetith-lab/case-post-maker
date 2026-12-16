/**
 * ③ 手動の画面の確認ページ（本番のビルドには入らない）。
 * 手元に testdata/ があればその症例写真、無ければ canvas で描いた仮の顔を使う（?draw を付けると必ず描いた顔）
 */
import { openManual } from '../src/manual';
import { testPhotos } from './testphotos';
import type { Doc, PhotoSource, RenderCtx } from '../src/doc/types';

function face(bg: string, skin: string, nose: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 900;
  c.height = 1200;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 900, 1200);
  g.fillStyle = '#2b211d';
  g.beginPath();
  g.ellipse(450, 520, 330, 400, 0, 0, 7);
  g.fill();
  g.fillStyle = skin;
  g.fillRect(350, 850, 200, 350);
  g.beginPath();
  g.ellipse(450, 600, 260, 350, 0, 0, 7);
  g.fill();
  g.fillStyle = '#222';
  for (const x of [340, 560]) {
    g.beginPath();
    g.ellipse(x, 560, 46, 18, 0, 0, 7);
    g.fill();
  }
  g.strokeStyle = '#8a5a48';
  g.lineWidth = 8;
  g.beginPath();
  g.moveTo(450, 580);
  g.lineTo(450 + nose, 700);
  g.lineTo(440, 710);
  g.moveTo(380, 800);
  g.quadraticCurveTo(450, 840, 520, 800);
  g.stroke();
  return c;
}
const small = (c: HTMLCanvasElement) => {
  const t = document.createElement('canvas');
  t.width = 180;
  t.height = 240;
  t.getContext('2d')!.drawImage(c, 0, 0, 180, 240);
  return t;
};
const real = new URLSearchParams(location.search).has('draw') ? null : await testPhotos().catch((e) => (console.warn('testdata を読めませんでした', e), null));
const src: Record<string, HTMLCanvasElement> = real ?? {
  b1: face('#8f979f', '#e2b89c', 30), a1: face('#9aa3ab', '#eac3a8', 12), b2: face('#777f88', '#d8ad90', 34), a2: face('#a7afb6', '#efcbb2', 10),
};
const ctx: RenderCtx = {
  photo: (id): PhotoSource | undefined => (src[id] ? { photo: src[id], analysis: null } : undefined),
  image: () => undefined,
  logo: () => undefined,
};
const shots = [['b1', '術前 正面'], ['a1', '術後1M 正面'], ['b2', '術前 斜め'], ['a2', '術後1M 斜め']].map(([id, label]) => ({ id, label, thumb: small(src[id]) }));
const w = window as unknown as { log: { exit: Doc[]; export: Doc[] }; photos: 'real' | 'drawn'; __src: typeof src };
w.__src = src;
w.photos = real ? 'real' : 'drawn';
w.log = { exit: [], export: [] };
const open = (doc?: Doc) =>
  openManual(document.querySelector('#app')!, {
    doc, ctx, shots,
    onExit: (d) => {
      w.log.exit.push(d);
      const b = document.createElement('button');
      b.textContent = '続きから開く';
      b.onclick = () => open(d);
      document.querySelector('#app')!.replaceChildren(b);
    },
    onExport: (d) => void w.log.export.push(d),
  });
open();
