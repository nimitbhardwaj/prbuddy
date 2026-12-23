/** The web UI's palette, for the terminal. */
export interface Theme {
  bg: string;
  fg: string;
  muted: string;
  faint: string;
  line: string;
  raised: string;
  panel: string;
  accent: string;
  accentFg: string;
  add: string;
  del: string;
  warn: string;
  addBg: string;
  delBg: string;
  cursor: string;
  select: string;
  /** Behind tags: the tone's own colour, faint. */
  accentBg: string;
  warnBg: string;
  delTag: string;
  addTag: string;
  /** On top of `accent`. */
  onAccent: string;
  code: { keyword: string; string: string; number: string; title: string; type: string; comment: string };
}

export const dark: Theme = {
  bg: '#0b0d12',
  fg: '#e6e8ee',
  muted: '#9aa3b2',
  faint: '#6b7383',
  line: '#232836',
  raised: '#171b24',
  panel: '#11141b',
  accent: '#6366f1',
  accentFg: '#a5b4fc',
  add: '#3fb950',
  del: '#f85149',
  warn: '#d29922',
  addBg: '#12261b',
  delBg: '#2d1517',
  cursor: '#2a2f45',
  select: '#33306b',
  accentBg: '#1e1f45',
  warnBg: '#33270c',
  delTag: '#451a1d',
  addTag: '#143822',
  onAccent: '#ffffff',
  code: {
    keyword: '#c4a7ff',
    string: '#9ddc8f',
    number: '#f5a97f',
    title: '#82b1ff',
    type: '#f2cc79',
    comment: '#737d90',
  },
};

export const light: Theme = {
  bg: '#ffffff',
  fg: '#171a21',
  muted: '#5b6474',
  faint: '#8b93a3',
  line: '#e2e5eb',
  raised: '#f1f3f6',
  panel: '#f7f8fa',
  accent: '#6366f1',
  accentFg: '#4f46e5',
  add: '#1a7f37',
  del: '#cf222e',
  warn: '#9a6700',
  addBg: '#e6ffec',
  delBg: '#ffebe9',
  cursor: '#e0e4ff',
  select: '#c7cbff',
  accentBg: '#e6e8ff',
  warnBg: '#fff3d1',
  delTag: '#ffdcd9',
  addTag: '#cdf5d8',
  onAccent: '#ffffff',
  code: {
    keyword: '#7c3aed',
    string: '#1a7f37',
    number: '#b35900',
    title: '#1d5fd1',
    type: '#8a6100',
    comment: '#6b7383',
  },
};
