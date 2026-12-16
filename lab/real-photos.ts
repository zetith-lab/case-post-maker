/** 手元の実写真（testdata）を、本番と同じ解析に通して読む。lab/vite.config.ts の開発サーバーでだけ動く */
import { classify, hasBoard, type Shot } from '../src/classify';
import { analyze, loadModels, rotated, uprightRotation } from '../src/detect';

/** testdata の中の組：フォルダ名と経過 */
export const REAL_SETS: Record<string, { before: string; after: string; when: string }> = {
  fk: { before: 'Before', after: '1M', when: '1M' },
  ik: { before: 'Before', after: '2w', when: '2W' },
};

/** 本番（src/main.ts の loadPhoto）と同じ縮小 */
async function loadPhoto(blob: Blob, max: number): Promise<HTMLCanvasElement> {
  const img = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c;
}

const list = async (path: string): Promise<string[]> => {
  const r = await fetch(`/lab-photos/${path}`).catch(() => null);
  return r?.ok && r.headers.get('content-type')?.includes('json') ? r.json() : [];
};

/** 読めなければ null（testdata がない・ふつうの開発サーバーで開いた） */
export async function realRounds(set: string, onEach: (done: number, all: number) => void): Promise<{ before: Shot[]; after: Shot[] } | null> {
  const s = REAL_SETS[set];
  if (!s) return null;
  const names = { before: await list(`${set}/${s.before}`), after: await list(`${set}/${s.after}`) };
  if (!names.before.length || !names.after.length) return null;
  await loadModels('/');
  const all = names.before.length + names.after.length;
  let done = 0;
  const read = async (key: 'before' | 'after') => {
    const out: Shot[] = [];
    for (const [i, name] of names[key].entries()) {
      const blob = await (await fetch(`/lab-photos/${set}/${s[key]}/${encodeURIComponent(name)}`)).blob();
      const file = new File([blob], name, { type: 'image/jpeg' });
      let photo = await loadPhoto(file, 1600);
      const rot = uprightRotation(photo);
      if (rot) photo = rotated(photo, rot);
      const a = analyze(photo);
      const shot: Shot = { id: `${key}-${i}`, name, file, photo, rot, a, angle: classify(a) };
      shot.skip = hasBoard(shot);
      out.push(shot);
      onEach(++done, all);
      await new Promise((r) => setTimeout(r));
    }
    return out;
  };
  return { before: await read('before'), after: await read('after') };
}
