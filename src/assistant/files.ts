/** 書き出した画像を渡す（Mac はダウンロード、iPad は共有シート）・書き出しに使う元サイズの写真を読む */
import type { Shot } from '../classify';
import { host, shotOf } from './state';

/** iPad・iPhone は共有シートから「画像を保存」。Mac はダウンロード */
const touch = () => matchMedia('(pointer: coarse)').matches;
export const canShare = (files: File[]) => touch() && !!navigator.canShare?.({ files });

/** 共有シートを閉じただけなら AbortError。押してから時間がたっていて開けないときは NotAllowedError */
export async function giveFiles(files: File[]): Promise<void> {
  if (canShare(files)) return navigator.share({ files });
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    // 続けて押すと、2 枚目からを捨てるブラウザがある
    await new Promise((r) => setTimeout(r, 120));
  }
}

/** 元サイズの写真を読んでから fn を実行し、終わったら手放す */
export async function withFull<T>(ids: (string | null)[], onStep: (done: number, all: number) => void, fn: () => Promise<T>): Promise<T> {
  const used = [...new Set(ids)].map(shotOf).filter((s): s is Shot => !!s && s.file.size > 0);
  try {
    for (const [i, s] of used.entries()) {
      onStep(i, used.length);
      s.full ??= await host.loadPhoto(s.fetchFull ? await s.fetchFull() : s.file, 3200, s.rot ?? 0);
    }
    onStep(used.length, used.length);
    return await fn();
  } finally {
    for (const s of used) s.full = undefined;
  }
}
