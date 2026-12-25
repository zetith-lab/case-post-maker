/**
 * 守屋先生モードの文章：ChatGPT への依頼文を組む・返事を分ける・ひな形の文字に入れる。
 * 画面は propose.ts。ここは文字と作品だけを扱う。
 */
import { tight } from '../doc/note';
import type { Doc, Layer, TextLayer } from '../doc/types';
import type { Patient } from '../dropbox';
import { BIG, bigTitle, fitIn, SIZE, SUB, TODO } from './post';

/** iPad・iPhone の「ショートカット」に作る名前 */
export const SHORTCUT = 'AligneGPT';
export const GUIDE_FILE = '守屋先生モード_文章.json';

export interface Ask {
  procedures: string; progress: string; sex: '女性' | '男性'; scope: '全顔モニター' | '部分モニター'; revision: boolean; concern: string; comment: string; english: boolean;
}
export interface Plan { title: string; lead: string }
export interface Reply { raw: string; plans: Plan[]; notes: { sub: string; pre: string; post1: string; post2: string }; caption: string }

/** 院の決まりを Dropbox に置いていないときに使う、一般的な決まり */
export const DEFAULT_GUIDE = `あなたは美容クリニックの症例投稿の文章を作るアシスタントです。
・です・ます調。やわらかく、1 文は短く
・医療広告ガイドラインに反する表現（最上級、効果の保証、満足度、誇張、安全の断定）は使わない`;

const FORMAT = `# 守ること
・依頼に書かれた事実だけを使い、効果や満足度を作らない
・価格・リスク・副作用、患者様の氏名や年齢は書かない
・案は 3 つ。言い方の方向を変える

# 答え方
次の形だけで答える。前置き、説明、飾りの記号は付けない。
[案1]
見出し：表紙の一番目立つ短い言葉。全角10文字以内で、特に見せたい言葉（2〜4文字）だけを「」で囲む。例：「すっ」と通る鼻筋へ
ポイント：施術の工夫が伝わる一文。全角22文字以内。例：鼻尖形成＋軟骨移植で整える自然な鼻先
[案2]
見出し：
ポイント：
[案3]
見出し：
ポイント：
[説明]
施術：術式を短くまとめる。全角16文字以内。依頼にある術式だけを使う。例：鼻先＋小鼻縮小
術前：術前の気になる点を全角9文字以内
変化：変化したところを全角9文字以内
工夫：工夫したところを全角9文字以内
[キャプション]
本文`;

/** AFTER 6M → 術後6ヶ月 */
export function progressOf(label: string): string {
  if (/^JUST/i.test(label)) return '術直後';
  const m = label.match(/(\d+)\s*(D|W|M|Y)/i);
  return m ? `術後${m[1]}${{ D: '日', W: '週間', M: 'ヶ月', Y: '年' }[m[2].toUpperCase() as 'D' | 'W' | 'M' | 'Y']}` : '';
}

export function caseText(a: Ask): string {
  return [
    `【術式】${a.procedures.trim()}`,
    `【経過】術前／${a.progress.trim()}`,
    `【属性】${a.sex}・${a.scope}・他院修正${a.revision ? 'あり' : 'なし'}`,
    `【悩み】${a.concern.trim()}`,
    `【一言コメント】${a.comment.trim()}`,
    `【英訳】${a.english ? 'あり（キャプションの最後に英訳を続ける）' : 'なし'}`,
  ].join('\n');
}
export function message(guide: string, body: string, again?: { raw: string; fix: string }): string {
  return [guide.trim(), FORMAT, `# 依頼\n${body}`, again && `# 前回の答え\n${again.raw}`, again && `# 直してほしいこと\n${again.fix.trim()}\n\n直したあと、上の「答え方」の形で全部を出し直す。`].filter(Boolean).join('\n\n');
}
export const shortcutUrl = (text: string) => `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT)}&input=text&text=${encodeURIComponent(text)}`;

/** 患者が分かる言葉が入っていないか。入っていれば、その理由（送らない） */
export function personal(text: string, p: Patient | null): string | null {
  const t = text.normalize('NFKC').replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  const flat = t.replace(/[\s・_-]/g, '');
  if (p?.karte && flat.includes(p.karte.normalize('NFKC'))) return 'カルテ番号が入っています';
  if (/\d{5,}/.test(t.replace(/\d{1,3}(,\d{3})+/g, ''))) return '5 桁以上の数字が入っています（カルテ番号ではありませんか）';
  if (p?.kana) {
    const kana = p.kana.normalize('NFKC').replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
    const parts = kana.split(/[\s・_]+/).filter(Boolean);
    // 2 文字以下の名前は「ハナ」のように普通の言葉と重なるので、敬称が付くときだけ
    if (flat.includes(parts.join('')) || parts.some((x) => (x.length > 2 ? flat.includes(x) : flat.includes(`${x}様`) || flat.includes(`${x}サン`)))) return '患者様の名前が入っています';
  }
  const m = t.match(/([一-龠々]{1,5})\s*様/g)?.find((x) => !/(患者|皆|客|同|仕|多|有|模|異)\s*様$/.test(x));
  return m ? `「${m}」は名前ではありませんか` : null;
}

/** 返事を分ける。「案」が 1 つもなければ null */
export function parse(raw: string): Reply | null {
  const t = raw.replace(/\r/g, '').replace(/\*\*/g, '');
  const part: Record<string, string> = {};
  const re = /^[ \t#>・-]*[[［【]\s*(案\s*[0-9０-９]+|説明|キャプション)\s*[\]］】][ \t]*/gm;
  const at = [...t.matchAll(re)];
  at.forEach((m, i) => (part[m[1].normalize('NFKC').replace(/\s/g, '')] ??= t.slice(m.index! + m[0].length, at[i + 1]?.index ?? t.length).trim()));
  const get = (s: string | undefined, k: string) => (s?.match(new RegExp(`^[ \\t・-]*${k}[ \\t]*[：:][ \\t]*(.+)$`, 'm'))?.[1] ?? '').trim().replace(/^[「『]([^「」『』]*)[」』]$/, '$1');
  const plans = Object.keys(part).filter((k) => k.startsWith('案')).map((k) => ({ title: get(part[k], '見出し'), lead: get(part[k], 'ポイント') })).filter((x) => x.title);
  if (!plans.length) return null;
  return { raw: raw.trim(), plans, notes: { sub: get(part['説明'], '施術'), pre: get(part['説明'], '術前'), post1: get(part['説明'], '変化'), post2: get(part['説明'], '工夫') }, caption: part['キャプション'] ?? '' };
}

/** 医療広告ガイドラインで避けたい言葉（見落としを減らすための目印。最後は先生が確かめる） */
const RISKY = /最高|最大限|No\.?\s*1|ナンバーワン|日本一|世界一|一番|最先端|他院より|絶対|必ず|100\s*[%％]|完全に|完璧|確実|一生もの|痛くない|痛みなし|腫れない|ダウンタイムなし|安全|リスクなし|満足|喜んで(?:いただ|頂|くださ|もら)|別人|劇的|生まれ変わ|誰でも|今だけ|激安|先着/gi;
export const risky = (s: string): string[] => [...new Set(s.normalize('NFKC').match(RISKY) ?? [])];

/* ---------- ひな形に入れる ---------- */
export type Slot = 'title' | 'lead' | 'sub' | 'pre' | 'post1' | 'post2';
const HINT: Partial<Record<Slot, string>> = { lead: TODO.lead, pre: TODO.pre, post1: TODO.post1, post2: TODO.post2 };
/** ids：見出しは大きさの違う文字の集まりなので、全部を覚える */
export interface Place { id: string; put: string; size: number; ids?: string[] }
export type Places = Partial<Record<Slot, Place>>;

/** 開いたときのひな形から、入れる場所を覚える */
export function findPlaces(d: Doc): Places {
  const out: Places = {};
  for (const l of d.pages.flatMap((p) => p.layers)) {
    if (l.kind !== 'text') continue;
    if (l.name === BIG) {
      if (out.title) out.title.ids!.push(l.id);
      else out.title = { id: l.id, put: l.text, size: l.size, ids: [l.id] };
    }
    if (l.name === SUB) out.sub ??= { id: l.id, put: l.text, size: l.size };
    for (const k of Object.keys(HINT) as Slot[]) if (l.text === HINT[k]) out[k] ??= { id: l.id, put: l.text, size: l.size };
  }
  return out;
}
/**
 * 案を作品に入れる。見出しとポイントは選んだ案に置きかえる。
 * 術式の行と説明は、先生が書きかえていたら触らない（ひな形のまま、または前の案のままのときだけ入れる）。
 */
export function applyPlan(d: Doc, places: Places, plan: Plan, notes: Reply['notes']): { doc: Doc; places: Places; missing: Slot[]; kept: Slot[] } {
  const want: Record<Slot, string> = { title: plan.title, lead: plan.lead, sub: notes.sub, pre: notes.pre, post1: notes.post1, post2: notes.post2 };
  const next: Places = { ...places }, kept: Slot[] = [];
  const done = new Set<Slot>();
  const swap = (l: Layer): Layer => {
    const k = (Object.keys(places) as Slot[]).find((x) => x !== 'title' && places[x]!.id === l.id);
    if (!k || l.kind !== 'text') return l;
    done.add(k);
    const at = places[k]!, main = k === 'lead';
    if (!want[k]) return l;
    if (!main && l.text !== at.put) return kept.push(k), l;
    let t: TextLayer = { ...l, text: k === 'sub' ? (l.text.match(/^.*?による/)?.[0] ?? '') + want[k] : want[k] };
    if (k === 'sub') t = fitIn(tight({ ...t, size: l.size === at.size ? SIZE.sub.size : l.size }), SIZE.sub.h);
    else if (main) {
      // 先生が大きさを変えていなければ、ひな形の大きさから入れ直す
      if (l.size === at.size) t.size = SIZE.lead.size;
      t = fitIn(tight(t), SIZE.lead.h);
    } else {
      t = tight(t);
      // 線が下に付く説明は、下の端を動かさない（長くなっても線に重ならない）
      if (k !== 'post2') t.y = l.y + l.h - t.h;
    }
    next[k] = { id: l.id, put: t.text, size: t.size };
    return t;
  };
  // 見出しは言葉によって文字の数も大きさも変わるので、前の文字と入れかえて組み直す
  const old = places.title?.ids ?? [];
  const big = (p: Doc['pages'][number]): Layer[] => {
    const at = p.layers.findIndex((l) => old.includes(l.id));
    if (at < 0 || !want.title) return p.layers;
    done.add('title');
    const x0 = Math.min(...p.layers.filter((l) => old.includes(l.id)).map((l) => l.x)) + 6;
    const put = bigTitle(p, want.title, x0);
    next.title = { id: put[0].id, put: want.title, size: put[0].size, ids: put.map((l) => l.id) };
    return p.layers.flatMap((l, i) => (i === at ? put : old.includes(l.id) ? [] : [l]));
  };
  const doc = { ...d, pages: d.pages.map((p) => ({ ...p, layers: big(p).map(swap) })) };
  return { doc, places: next, missing: (Object.keys(want) as Slot[]).filter((k) => want[k] && !done.has(k)), kept };
}
