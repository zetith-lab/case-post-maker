/**
 * 院・医師の設定（端末ごとに保存）。
 * 院ごとに、表記の言葉づかい・ロゴの位置・投稿の最後に付ける文の型・ハッシュタグ・住所などを持つ。
 * 医師ごとに、名前・肩書き・宣材写真（この端末に縮小して保存）を持つ。
 */
import type { LabelWord, Place } from './finish';
import { CLINIC_ADDRESS, OFFICIAL_DOCTORS } from './zetith-data';

export interface Clinic {
  id: string;
  name: string;
  /** Instagram のアカウント（@ から） */
  handle: string;
  /** 症例フォルダ名の先頭の院の欄（銀・池・新・心・福）。患者を開くとこの院に切り替わる */
  match: string;
  /** 表記の言葉づかい（空なら書き出しテンプレートのまま） */
  labelWord: LabelWord | '';
  /** 表記の形（空ならテンプレートのまま） */
  labelShape: 'text' | 'pill' | '';
  /** ロゴの位置（空ならテンプレートのまま） */
  logoPlace: Place | '';
  /** 投稿の最後に付ける文の型。{names} などを術式マスタの中身に置き換える */
  format: string;
  hashtags: string;
  /** 院の住所（公式サイトより。{address} で使える） */
  address: string;
  /** 住所・予約の案内など */
  footer: string;
  /** Dropbox の症例写真フォルダ（例: 症例写真 や チーム/福岡/症例写真）。空なら自動で探す */
  root: string;
}
export interface Doctor {
  id: string;
  name: string;
  /** 肩書き（院長・形成外科専門医など） */
  title: string;
  clinicId: string;
  handle: string;
  /** 宣材写真（縮小した JPEG の data URL）。この端末にだけ保存する */
  photo: string;
}

export const DEFAULT_FORMAT = `【施術内容】
{names}
【費用】
{price}
【モニター価格】
{monitor}
【リスク・副作用】
{risk}
【ダウンタイム】
{downtime}
【担当医】
{doctor}

{footer}

{hashtags}`;

const clinic = (id: string, name: string, handle: string, match: string, o: Partial<Clinic> = {}): Clinic => ({
  id,
  name,
  handle,
  match,
  labelWord: '',
  labelShape: '',
  logoPlace: '',
  format: DEFAULT_FORMAT,
  hashtags: '',
  footer: '',
  address: CLINIC_ADDRESS[id] ?? '',
  root: '',
  ...o,
});
const seedClinics = (): Clinic[] => [
  clinic('ginza', '銀座', 'zetith_official', '銀'),
  clinic('ikebukuro', '池袋', 'zetith_ikebukuro', '池'),
  clinic('shinjuku', '新宿', 'zetith_shinjuku', '新', { labelWord: 'enja', labelShape: 'pill' }),
  clinic('osaka', '大阪', 'zetithbeautyclinic_osaka', '心'),
  clinic('fukuoka', '福岡', 'zetithbeautyclinic_fukuoka', '福', { labelWord: 'jashort' }),
];

const CKEY = 'aligne-clinics-v1';
const DKEY = 'aligne-doctors-v1';
const AKEY = 'aligne-active-v1';

const read = <T>(k: string, d: () => T): T => {
  try {
    const raw = localStorage.getItem(k);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    /* 読めなければ初期値 */
  }
  return d();
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
};

/** 以前の初期値で銀座院に守屋先生のアカウントが入っていたのを、院のアカウントに直す（自分で書き換えた値はそのまま） */
const fixHandle = (c: Clinic): Clinic => (c.id === 'ginza' && c.handle === 'zetith.aki' ? { ...c, handle: 'zetith_official' } : c);
export let clinics: Clinic[] = read(CKEY, seedClinics).map((c) => fixHandle({ ...clinic(c.id, c.name, c.handle, c.match), ...c }));
const SKEY = 'aligne-doctors-seeded-v1';
/** 公式サイトの医師一覧（zetith-data.ts）を、まだ入っていない人だけ足す。消した人は戻さない */
function withOfficialDoctors(list: Doctor[]): Doctor[] {
  const seen = read<string[]>(SKEY, () => []);
  const out = [...list];
  for (const o of OFFICIAL_DOCTORS) {
    const id = 'off-' + o.key;
    if (seen.includes(id) || out.some((d) => d.id === id)) continue;
    out.push({ id, name: o.name, title: o.title, clinicId: o.clinics[0] ?? '', handle: o.handle, photo: '' });
    seen.push(id);
  }
  write(SKEY, seen);
  return out;
}
export let doctors: Doctor[] = withOfficialDoctors(read(DKEY, () => [] as Doctor[]));
write(DKEY, doctors);
let active = read(AKEY, () => ({ clinic: 'ginza', doctor: '' }));

export const activeClinic = (): Clinic => clinics.find((c) => c.id === active.clinic) ?? clinics[0];
