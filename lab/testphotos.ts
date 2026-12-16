/**
 * 見本ページ用：手元の testdata/ にある症例写真を読む（dev サーバーでだけ読める。lab/ は本番のビルドに入らない）。
 * 読む写真は testdata/manual.json に { "before": ["/testdata/…"], "after": ["/testdata/…"] } で書く（症例の名前や日付をリポジトリに残さないため）。
 * 写真は読むだけで、どこにも保存・送信しない。一覧が無ければ null（描いた顔を使う）。
 */
import { analyze, loadModels, rotated, uprightRotation, type Analysis } from '../src/detect';
import { classify, type Angle } from '../src/classify';

type Found = { c: HTMLCanvasElement; a: Analysis };

/** 無いファイルには dev サーバーが index.html を返すので、画像かどうかで見分ける */
async function load(url: string): Promise<HTMLCanvasElement | null> {
  const r = await fetch(url);
  if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) return null;
  const u = URL.createObjectURL(await r.blob());
  try {
    const img = new Image();
    img.src = u;
    await img.decode();
    const c = rotated(img, 0, 2400);
    const deg = uprightRotation(c);
    return deg ? rotated(c, deg) : c;
  } finally {
    URL.revokeObjectURL(u);
  }
}

/** 正面と、左右どちらかの斜めを 1 枚ずつ探す */
async function scan(urls: string[], want: Angle[]) {
  const out = new Map<Angle, Found>();
  for (const url of urls) {
    const c = await load(url);
    if (!c) continue;
    const a = analyze(c);
    const k = classify(a);
    if (a.faceFound && a.lm && want.includes(k) && !out.has(k)) out.set(k, { c, a });
    if (want.every((x) => out.has(x))) break;
  }
  return out;
}

/** 2 枚の目の位置と大きさをそろえて 4:5 に切り出す（切り出しと拡大縮小だけ。写真の形と色は変えない） */
function cropPair(pair: Found[]): HTMLCanvasElement[] {
  const EY = 0.46;
  const at = pair.map(({ c, a }) => {
    const p = (i: number) => ({ x: a.lm![i * 2], y: a.lm![i * 2 + 1] });
    const [l, r, chin] = [p(33), p(263), p(152)];
    const x = (l.x + r.x) / 2, y = (l.y + r.y) / 2;
    const face = Math.hypot(chin.x - x, chin.y - y);
    // 写真からはみ出さない、いちばん広い切り出しの高さ
    const max = Math.min(y / EY, (c.height - y) / (1 - EY), (Math.min(x, c.width - x) * 2) / 0.8);
    return { c, x, y, face, room: max / face };
  });
  const tall = Math.min(3.1, ...at.map((s) => s.room));
  return at.map((s) => {
    const h = s.face * tall, w = h * 0.8;
    const o = document.createElement('canvas');
    o.width = 1200;
    o.height = 1500;
    const g = o.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(s.c, s.x - w / 2, s.y - h * EY, w, h, 0, 0, 1200, 1500);
    return o;
  });
}

export async function testPhotos(): Promise<Record<'b1' | 'a1' | 'b2' | 'a2', HTMLCanvasElement> | null> {
  const r = await fetch('/testdata/manual.json').catch(() => null);
  if (!r?.ok || !r.headers.get('content-type')?.includes('json')) return null;
  const list = (await r.json()) as { before: string[]; after: string[] };
  await loadModels('/');
  const want: Angle[] = ['front', 'obliqueL', 'obliqueR'];
  const B = await scan(list.before, want);
  const A = await scan(list.after, want);
  const side = (['obliqueL', 'obliqueR'] as const).find((k) => B.has(k) && A.has(k));
  if (!B.has('front') || !A.has('front') || !side) return null;
  const [b1, a1] = cropPair([B.get('front')!, A.get('front')!]);
  const [b2, a2] = cropPair([B.get(side)!, A.get(side)!]);
  return { b1, a1, b2, a2 };
}
