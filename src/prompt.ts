export const PROGRESS_OPTIONS = [
  { value: 'JustAfter', label: '術直後', text: '術直後' },
  { value: '1week', label: '1週間', text: '術後1週間' },
  { value: '2w', label: '2週間', text: '術後2週間' },
  { value: '1M', label: '1ヶ月', text: '術後1ヶ月' },
  { value: '3M', label: '3ヶ月', text: '術後3ヶ月' },
  { value: '6M', label: '6ヶ月', text: '術後6ヶ月' },
] as const;
export type Progress = (typeof PROGRESS_OPTIONS)[number]['value'];
