/** マイテンプレートで使う画像の保存先（IndexedDB）。最初に読む main からも使うので、ほかの部品は読み込まない */
const DB = 'aligne-manual';
const STORE = 'images';
/** 守屋先生モードの使い回しページの一覧・宣材と、マイテンプレートの一覧（localStorage）の名前 */
export const POST_PAGES_KEY = 'aligne-post-pages-v1';
export const SENZAI_KEY = 'aligne-senzai-v1';
/** 守屋先生モードの途中保存 */
export const POST_WORK_KEY = 'aligne-post-work-v1';
/** カスタムの途中の作品 */
export const MANUAL_WORK_KEY = 'aligne-manual-work-v1';
export const TEMPLATES_KEY = 'aligne-manual-templates-v1';

function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function idb<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((res, rej) => {
      const t = d.transaction(STORE, mode);
      const r = f(t.objectStore(STORE));
      t.oncomplete = () => res(r.result);
      t.onerror = t.onabort = () => rej(t.error);
    });
  } finally {
    d.close();
  }
}

/** マイテンプレートでも使い回しページでも宣材でも途中保存でも使っていない画像を、この端末から消す（以前の版では、足した画像がすべて残っていた） */
export async function pruneImages(): Promise<void> {
  try {
    const keys = (await idb('readonly', (s) => s.getAllKeys())).map(String);
    if (!keys.length) return;
    const used = (localStorage.getItem(TEMPLATES_KEY) ?? '') + (localStorage.getItem(POST_PAGES_KEY) ?? '') + (localStorage.getItem(SENZAI_KEY) ?? '') + (localStorage.getItem(POST_WORK_KEY) ?? '') + (localStorage.getItem(MANUAL_WORK_KEY) ?? '');
    for (const k of keys) if (!used.includes(k)) await idb('readwrite', (s) => s.delete(k));
  } catch (e) {
    console.warn('使っていない画像を消せませんでした', e);
  }
}
