/** 書き出すときの「Dropbox にも保存しますか？」。3つのモードで同じ文言・同じ保存先の見せ方にそろえる */
import { createdFolder, type Patient } from '../dropbox';
import { icon } from '../icons';
import { esc } from './parts';

/** 画面に出す保存先（先頭の / は外し、階層は「 / 」で区切る） */
export const showFolder = (folder: string) => folder.replace(/^\//, '').replace(/\//g, ' / ');

/** 保存するなら true、しないなら false。閉じたとき（Esc）はしない */
export function askSave(p: Patient, o: { rounds: string[]; what: string; date?: Date }, count: number): Promise<boolean> {
  const folder = showFolder(createdFolder(p, o));
  return new Promise((done) => {
    const el = document.createElement('div');
    el.className = 'overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Dropbox にも保存しますか？');
    el.innerHTML = `<div class="box"><p><b>Dropbox にも保存しますか？</b></p>
      <p class="note">${count} 枚を、この患者のフォルダの「作成画像」に残します。</p>
      <p class="note" style="word-break:break-all">保存先：${esc(folder)}</p>
      <div class="cont" style="margin-top:12px"><button class="btn" data-yes>${icon('folder', 18)}保存する</button><button class="btn ghost" data-no>保存しない</button></div></div>`;
    const end = (v: boolean) => {
      el.remove();
      document.removeEventListener('keydown', key, true);
      done(v);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), end(false));
    document.addEventListener('keydown', key, true);
    el.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-yes],[data-no]');
      if (b) end(b.hasAttribute('data-yes'));
    });
    document.body.append(el);
    el.querySelector<HTMLElement>('[data-yes]')!.focus();
  });
}
