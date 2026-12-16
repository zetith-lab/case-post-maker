/**
 * src/doc の model・catalog・typestore・autofill の確認（写真はダミー。患者写真は使わない）。
 * 実行: npx esbuild tools/doc-model/check.ts --bundle --platform=node --format=esm --log-level=warning | node --input-type=module -
 */
import assert from 'node:assert/strict';
import type { Angle, Shot } from '../../src/classify';
import { clinics } from '../../src/profile';
import * as M from '../../src/doc/model';
import * as C from '../../src/doc/catalog';
import * as T from '../../src/doc/typestore';
import { anglesFor, docFromType, swapShot } from '../../src/doc/autofill';
import type { CaseTypeFile, Doc, PhotoLayer } from '../../src/doc/types';

let n = 0;
const test = async (name: string, f: () => unknown) => {
  await f();
  n++;
  console.log('✓', name);
};
const YAW: Record<Angle, number> = { front: 0, aori: 0, obliqueL: -35, obliqueR: 35, profileL: -80, profileR: 80 };
const shot = (id: string, angle: Angle, skip = false) =>
  ({ id, name: id, angle, skip, photo: {}, a: { faceFound: false, yaw: YAW[angle], pitch: angle === 'aori' ? -40 : 5 } }) as unknown as Shot;
const all: Angle[] = ['front', 'obliqueL', 'obliqueR', 'profileL', 'profileR', 'aori'];
const set = (angles: Angle[]) => ({ before: angles.map((a) => shot(`b-${a}`, a)), after: angles.map((a) => shot(`a-${a}`, a)) });
const photos = (d: Doc) => d.pages.flatMap((p) => p.layers).filter((l): l is PhotoLayer => l.kind === 'photo');
const freeze = <X>(x: X): X => {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) (Object.freeze(x), Object.values(x).forEach(freeze));
  return x;
};
/** 凍らせた Doc を渡すので、書き換えると例外になる */
const doc3 = () => {
  let d = M.newDoc('manual', 'テスト');
  const pg = d.pages[0];
  d = M.addLayers(d, pg.id, (['photo', 'text', 'shape', 'image', 'logo'] as const).map((k) => M.newLayer(k, pg)));
  return freeze(d);
};
const ids = (d: Doc, p = 0) => d.pages[p].layers.map((l) => l.id);

await test('全部の型 × 全部の院 × 写真のそろい方で作品を作れる', () => {
  const sets = [set(all), set(['front']), set(['obliqueR', 'profileR']), set([]), { before: set(all).before, after: [] }, { before: [], after: set(all).after }];
  for (const t of C.BUILTIN_TYPES)
    for (const c of ['', ...clinics.map((x) => x.id)])
      for (const s of sets) {
        const d = docFromType(freeze(structuredClone(t)), s, { clinicId: c, afterLabel: 'AFTER 6M', chevron: true });
        assert.ok(d.pages.length);
        assert.deepEqual(M.normalizeDoc(JSON.parse(JSON.stringify(d))), d, `${t.id} 正規化しても変わらない`);
        for (const p of d.pages) for (const l of p.layers) assert.ok(l.x >= 0 && l.y >= 0 && l.x + l.w <= p.w && l.y + l.h <= p.h, t.id);
        if (s === sets[0]) for (const l of photos(d)) assert.equal(l.shotId, `${l.role === 'before' ? 'b' : 'a'}-${l.angleHint}`);
        if (s === sets[3]) for (const l of photos(d)) assert.equal(l.shotId, null);
      }
});
await test('仕様の大きさ・ページ数', () => {
  const got = C.BUILTIN_TYPES.map((t) => {
    const d = docFromType(t, set(all));
    return `${t.id} ${d.pages[0].w}x${d.pages[0].h} ${d.pages.length}`;
  });
  assert.deepEqual(got, [
    'campaign 810x1080 2', 'catalog-pair 1080x806 1', 'catalog-rows 1080x496 2', 'face-pair 1080x1012 6', 'story-lr 540x520 2',
    'story-tb 1080x534 2', 'part-pair 1080x540 1', 'part-split 1080x534 2', 'concern-card 1080x948 1', 'reel-pair 1080x750 2',
  ]);
});
await test('ラベルは院の言葉づかい', () => {
  const text = (id: string) => photos(docFromType(C.builtinType('face-pair')!, set(['front']), { clinicId: id, afterLabel: 'AFTER 6M' })).slice(0, 2).map((l) => `${l.label!.text}/${l.label!.style}`);
  assert.deepEqual(text('ginza'), ['BEFORE/corner', 'AFTER 6M/corner']);
  assert.deepEqual(text('shinjuku'), ['BEFORE/box', 'AFTER（術後6ヶ月）/box']);
  assert.deepEqual(text('fukuoka'), ['術前/corner', '6ヶ月/corner']);
});
await test('向き：そろっている側を選ぶ・該当なしは使わない・片方だけ・自分の型は決めたとおり', () => {
  assert.deepEqual(anglesFor(C.builtinType('campaign')!, set(['front', 'obliqueR'])), ['obliqueR']);
  assert.deepEqual(anglesFor(C.builtinType('catalog-rows')!, set(['obliqueR', 'profileR'])), ['obliqueR', 'profileR']);
  const skip = docFromType(C.builtinType('catalog-pair')!, { before: [shot('x', 'front', true)], after: [shot('y', 'front')] });
  assert.deepEqual(photos(skip).map((l) => l.shotId), [null, 'y']);
  const own = { ...C.builtinType('campaign')!, id: 'mine', builtin: false };
  assert.deepEqual(photos(docFromType(own, set(['profileR']))).map((l) => l.shotId), [null, null]);
  assert.equal(docFromType(C.builtinType('face-pair')!, set(['front']), { dropEmptyPages: true }).pages.length, 1);
});
await test('2 組の型は向きを順番に入れる・ペアの id はページごとに別', () => {
  const s = C.slotsFor('pair', 1080, 540).slots;
  const t = { ...C.builtinType('catalog-pair')!, id: 'g', builtin: false, h: 1080, slots: [...s, ...s.map((x) => ({ ...x, y: 540, pairId: 'p2' }))], angles: ['front', 'obliqueL', 'profileL'] as Angle[] };
  const d = docFromType(t, set(all));
  assert.equal(d.pages.length, 2);
  assert.deepEqual(photos(d).map((l) => l.shotId), ['b-front', 'a-front', 'b-obliqueL', 'a-obliqueL', 'b-profileL', 'a-profileL', null, null]);
  assert.equal(new Set(photos(d).map((l) => l.pairId)).size, 4);
});
await test('swapShot・setPairTone（ページをまたぐペアも）', () => {
  const d = freeze(docFromType(C.builtinType('campaign')!, set(all)));
  const [b] = photos(d);
  const s = swapShot(M.updateLayers(d, b.id, { adjust: { zoom: 2, dx: 1, dy: 1, rot: 1 } }), b.id, 'new');
  assert.equal(photos(s)[0].shotId, 'new');
  assert.equal(photos(s)[0].adjust.zoom, 1);
  const t = M.setPairTone(d, b.id, { brightness: 300, warmth: 10 });
  assert.deepEqual(photos(t).map((l) => l.tone), [0, 1].map(() => ({ brightness: 100, contrast: 0, saturation: 0, warmth: 10 })));
  assert.equal(photos(d)[0].tone.brightness, 0);
});
await test('レイヤー：順番・複製・削除・まとめる・ほどく（元の Doc は変わらない）', () => {
  const d = doc3();
  const [a, b, c, e, f] = ids(d);
  assert.deepEqual(ids(M.moveLayer(d, a, 2)), [b, c, a, e, f]);
  assert.deepEqual(ids(M.restackLayers(d, [a, c], 'front')), [b, e, f, a, c]);
  assert.deepEqual(ids(M.restackLayers(d, [c, f], 'back')), [c, f, a, b, e]);
  assert.deepEqual(ids(M.restackLayers(d, [a, b], 'forward')), [c, a, b, e, f]);
  assert.deepEqual(ids(M.restackLayers(d, [e, f], 'backward')), [a, b, e, f, c]);
  assert.equal(M.restackLayers(d, f, 'front'), d);
  const dup = M.duplicateLayers(d, [a, b]);
  assert.deepEqual(ids(dup.doc), [a, b, ...dup.ids, c, e, f]);
  const g = freeze(M.groupLayers(d, [a, c, e]));
  assert.deepEqual(ids(g), [b, a, c, e, f]);
  const gid = g.pages[0].layers[1].groupId;
  assert.ok(gid);
  assert.equal(M.ungroupLayers(g, a).pages[0].layers.some((l) => l.groupId), false);
  assert.equal(M.removeLayers(g, [a, c]).pages[0].layers.some((l) => l.groupId), false);
  const gd = M.duplicateLayers(g, [a, c, e]).doc.pages[0].layers.map((l) => l.groupId).filter(Boolean);
  assert.equal(new Set(gd).size, 2);
});
await test('ページ：追加・複製・削除・順番', () => {
  const d = freeze(docFromType(C.builtinType('catalog-pair')!, set(all)));
  const two = freeze(M.duplicatePage(d, d.pages[0].id));
  assert.equal(new Set(photos(two).map((l) => l.pairId)).size, 2);
  assert.equal(new Set(photos(two).map((l) => l.id)).size, 4);
  const [p, q] = two.pages.map((x) => x.id);
  assert.deepEqual(M.movePage(two, p, 1).pages.map((x) => x.id), [q, p]);
  assert.equal(M.removePage(d, p), d);
  assert.deepEqual(M.removePage(two, p).pages.map((x) => x.id), [q]);
  assert.equal(M.addPage(d).pages[1].h, 806);
  const c = M.duplicateDoc(two);
  assert.notEqual(c.id, two.id);
  assert.equal(new Set([...photos(c), ...photos(two)].map((l) => l.id)).size, 8);
  assert.deepEqual(M.cloneDoc(two), two);
});
await test('normalizeDoc は何を渡しても落ちない', () => {
  const junk: unknown[] = [null, undefined, 1, 'x', [], {}, { pages: 'x' }, { pages: [null, { layers: [null, 3, { kind: 'zzz' }] }] }, { from: 1, createdAt: 'いつか' }];
  for (const k of ['photo', 'text', 'shape', 'image', 'logo'])
    for (const v of [null, NaN, 'x', -1, {}, []])
      junk.push({ pages: [{ w: v, h: v, bg: v, bgImage: v, layers: [{ id: 'a', kind: k, x: v, w: v, opacity: v, adjust: v, tone: v, label: v, band: v, stroke: v, border: v, lineColors: v, text: v, src: v, angleHint: v }, { id: 'a', kind: k }] }] });
  for (const j of junk) {
    const d = M.normalizeDoc(j);
    assert.ok(d.pages.length && d.pages.every((p) => p.w >= 1 && p.h >= 1));
    assert.equal(new Set(d.pages.flatMap((p) => p.layers.map((l) => l.id))).size, d.pages.flatMap((p) => p.layers).length);
    assert.deepEqual(M.normalizeDoc(JSON.parse(JSON.stringify(d))), d);
  }
  assert.deepEqual(M.normalizeDoc(JSON.parse(JSON.stringify(doc3()))).pages[0].layers.length, 5);
});
await test('院ごとの並び：仕様の 3 つが上・全部の型が出る', () => {
  const f = T.emptyTypeFile();
  assert.deepEqual(Object.keys(C.TOP_TYPES).sort(), clinics.map((c) => c.id).sort());
  for (const c of clinics) {
    const l = T.listTypes(f, c.id).map((t) => t.id);
    assert.deepEqual(l.slice(0, 3), C.TOP_TYPES[c.id]);
    assert.equal(l.length, C.BUILTIN_TYPES.length);
  }
});

const memory = (init: unknown = null) => {
  const m = { data: init, writes: 0, fail: false };
  const a: T.TypeStoreAdapter = {
    async read() {
      if (m.fail) throw new Error('通信');
      return structuredClone(m.data) as CaseTypeFile | null;
    },
    async write(f) {
      m.writes++;
      m.data = structuredClone(f);
    },
  };
  return { m, a };
};
const draft = (): T.NewCaseType => ({ name: '池袋 リールの小窓', w: 600, h: 800, ...C.slotsFor('split', 600, 800), label: null, blurEyes: false, blackBg: 0, angles: ['front'], clinics: ['ikebukuro'] });
await test('型を作る・直す・消す・隠す・並べ替える', async () => {
  const { m, a } = memory();
  const s = new T.TypeStore(a);
  await s.load();
  const t = await s.create(draft());
  assert.ok(s.list('ikebukuro').some((x) => x.id === t.id) && !s.list('ginza').some((x) => x.id === t.id));
  await s.move('ikebukuro', t.id, 0);
  assert.equal(s.list('ikebukuro')[0].id, t.id);
  await s.remove('campaign');
  assert.ok(!s.list('ikebukuro').some((x) => x.id === 'campaign') && s.find('campaign'));
  await s.move('ikebukuro', t.id, 2);
  assert.equal(s.list('ikebukuro')[2].id, t.id);
  await s.setHidden('campaign', false);
  assert.ok(s.list('ikebukuro').findIndex((x) => x.id === 'campaign') <= 1);
  await s.update(t.id, { name: '新しい名前' });
  assert.equal(s.find(t.id)!.name, '新しい名前');
  await assert.rejects(s.update('campaign', { name: 'x' }));
  await assert.rejects(s.create({ ...draft(), w: 0 }));
  // 続けて押しても、ほかの Mac の変更があっても消えない
  const s2 = new T.TypeStore(a);
  await Promise.all([s.create(draft()), s.create(draft())]);
  await s2.create(draft());
  await s.create(draft());
  assert.equal(s.file.types.length, 5);
  await s.remove(t.id);
  assert.equal(s.file.types.length, 4);
  assert.ok(!s.file.order.ikebukuro.includes(t.id));
  // 読めないときは書かない
  const w = m.writes;
  m.fail = true;
  await assert.rejects(s.create(draft()));
  m.fail = false;
  m.data = { v: 2, types: [] };
  await assert.rejects(s.create(draft()));
  assert.equal(m.writes, w);
});
await test('書き出し・読み込み・保存先の切り替え', async () => {
  const s = new T.TypeStore(memory().a);
  const t = await s.create(draft());
  const other = new T.TypeStore(memory().a);
  await other.create(draft());
  await other.import(s.export());
  assert.equal(other.file.types.length, 2);
  await assert.rejects(other.import(new Blob(['{"a":1}'])));
  await assert.rejects(other.import(new Blob(['こわれた'])));
  const box = memory();
  let name = '';
  await s.use(T.dropboxTypeAdapter({ read: (x) => ((name = x), box.a.read()), write: (_, o) => box.a.write(o as CaseTypeFile) }), { merge: true });
  assert.equal(name, '型.json');
  assert.equal((box.m.data as CaseTypeFile).types[0].id, t.id);
  const ls = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v) };
  await new T.TypeStore().create(draft());
  assert.equal(JSON.parse(ls.get('aligne-types-v1')!).types.length, 1);
  ls.set('aligne-types-v1', '{こわれた');
  assert.equal((await new T.TypeStore().load()).types.length, 0);
});
await test('壊れた型だけ捨てる', () => {
  const ok = { ...draft(), id: 'ok' };
  const bad = [null, 1, {}, { ...ok, id: 'b1', w: 'x' }, { ...ok, id: 'b2', slots: [] }, { ...ok, id: 'b3', slots: [null] }, { ...ok, id: 'b4', arrangement: 'zzz' }, { ...ok, id: 'campaign' }, { ...ok, id: 'b5', w: 1e9 }];
  const f = T.parseTypeFile({ v: 1, types: [...bad, ok, ok], hiddenBuiltins: ['campaign', 'ない'], order: { ginza: ['ok', 3], osaka: 'x' } })!;
  assert.deepEqual(f.types.map((t) => t.id), ['ok']);
  assert.deepEqual(f.hiddenBuiltins, ['campaign']);
  assert.deepEqual(f.order, { ginza: ['ok'] });
});
await test('この形を型にする：どの型の作品からも同じ形に戻る', () => {
  for (const t of C.BUILTIN_TYPES) {
    const d = freeze(docFromType(t, set(all), { clinicId: 'ginza' }));
    const back = T.typeFromLayout(d, d.pages[0].id)!;
    const { type } = T.createType(T.emptyTypeFile(), back);
    for (const k of ['arrangement', 'w', 'h', 'slots', 'label', 'blurEyes', 'blackBg', 'angles'] as const) assert.deepEqual(type[k], t[k], `${t.id} ${k}`);
  }
  assert.equal(T.typeFromLayout(M.newDoc('manual', 'x'), 'ない'), null);
});
console.log(`\n${n} 件すべて通りました`);
