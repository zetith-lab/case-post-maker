/**
 * ③ 手動の画面の確認ページ（本番のビルドには入らない）。
 * 手元に testdata/ があればその症例写真、無ければ canvas で描いた仮の顔を使う（?draw を付けると必ず描いた顔）
 */
import { manualCtx, openManual, type ManualStart } from '../src/manual';
import { docFromType } from '../src/doc/autofill';
import { builtinType } from '../src/doc/catalog';
import { exportDoc } from '../src/doc/export';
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
const w = window as unknown as { log: { exit: Doc[]; export: Doc[] }; photos: 'real' | 'drawn'; __src: typeof src; files: { name: string; size: number }[]; fail?: string };
w.__src = src;
w.photos = real ? 'real' : 'drawn';
w.log = { exit: [], export: [] };
/** ?from=blank|template|cases|doc で、始め方を変えて開く */
const start = (): ManualStart | undefined => {
  const from = new URLSearchParams(location.search).get('from');
  if (from === 'template') return { from };
  if (from === 'cases') return { from, cases: [{ before: 'b1', after: 'a1', title: '鼻尖形成' }, { before: 'b2', after: 'a2', title: '鼻翼縮小' }, { before: 'b1', after: null, title: '軟骨移植' }] };
  if (from === 'doc') {
    // ② の型から作った作品の代わり（1 枚ずつ別のページ）
    const d = docFromType(builtinType('story-lr')!, { before: [], after: [] });
    const ids: Record<string, string> = { before: 'b1', after: 'a1' };
    return { from, doc: { ...d, pages: d.pages.map((p) => ({ ...p, layers: p.layers.map((l) => (l.kind === 'photo' ? { ...l, shotId: ids[l.role] } : l)) })) } };
  }
  return undefined;
};
const open = (s?: ManualStart) =>
  openManual({
    root: document.querySelector('#app')!, start: s, ctx, shots,
    onExit: (d) => {
      w.log.exit.push(d);
      const b = document.createElement('button');
      b.textContent = '続きから開く';
      b.onclick = () => open({ from: 'doc', doc: d });
      document.querySelector('#app')!.replaceChildren(b);
    },
    // 本物の書き出し（exportDoc）まで通す。画像は大きさだけ記録して捨てる
    onExport: async (d) => {
      if (w.fail) throw new Error(w.fail);
      const files = await exportDoc(d, manualCtx(ctx), 'image/png');
      w.files = files.map((f) => ({ name: f.name, size: f.blob.size }));
      w.log.export.push(d);
    },
  });
open(start());
