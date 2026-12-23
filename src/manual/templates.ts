/** マイテンプレート（この端末の localStorage。写真は入れずに配置だけ） */
import type { Doc } from '../doc/types';
import { pruneImages, TEMPLATES_KEY as KEY } from './image-store';
import { keepImages } from './images';
import { stripDoc, uid } from './ops';

export interface MyTemplate { id: string; name: string; savedAt: string; doc: Doc }

export function listTemplates(): MyTemplate[] {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(a) ? a.filter((t) => t?.doc?.pages?.length) : [];
  } catch {
    return [];
  }
}
/** 保存できたら true（端末の空きが足りないときは false） */
function write(a: MyTemplate[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
    return true;
  } catch {
    return false;
  }
}
export async function saveTemplate(name: string, doc: Doc): Promise<boolean> {
  await keepImages(doc);
  const ok = write([{ id: uid(), name, savedAt: new Date().toISOString(), doc: { ...stripDoc(doc), name } }, ...listTemplates()]);
  if (!ok) void pruneImages();
  return ok;
}
export function removeTemplate(id: string): void {
  write(listTemplates().filter((t) => t.id !== id));
  void pruneImages();
}
