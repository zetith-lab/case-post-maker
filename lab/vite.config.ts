/**
 * 見本（lab）を手元の実写真で見るための開発サーバー。使い方： npx vite --config lab/vite.config.ts
 * 本番のビルドは ../vite.config.ts を使うので、ここの内容は入らない。
 * 上の階層にある testdata/（git に入れていない）を、この Mac の中からだけ読めるようにする。読むだけで、写しは作らない。
 */
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';
import base from '../vite.config';

function findTestdata(): string | null {
  for (let d = process.cwd(); ; d = dirname(d)) {
    if (existsSync(join(d, 'testdata'))) return join(d, 'testdata');
    if (d === dirname(d)) return null;
  }
}

const photos: Plugin = {
  name: 'lab-photos',
  apply: 'serve',
  configureServer(server) {
    const root = findTestdata();
    const images = (dir: string) => (root && existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => /\.jpe?g$/i.test(f)).sort() : []);
    // /lab-photos/<組>/<回> … 名前の一覧、/lab-photos/<組>/<回>/<名前> … 写真
    server.middlewares.use('/lab-photos', (req, res) => {
      const [set = '', round = '', name] = decodeURIComponent((req.url ?? '').split('?')[0]).split('/').filter(Boolean);
      const safe = [set, round].every((s) => /^[\w-]+$/.test(s));
      const list = safe ? images(join(set, round)) : [];
      res.setHeader('Cache-Control', 'no-store');
      if (!name) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(list));
      } else if (list.includes(name)) {
        res.setHeader('Content-Type', 'image/jpeg');
        createReadStream(join(root!, set, round, name)).pipe(res);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
  },
};

export default { ...base, server: { ...base.server, host: 'localhost' }, plugins: [photos] };
