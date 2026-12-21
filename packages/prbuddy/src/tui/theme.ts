/** The web UI's palette, for the terminal. `bg` is left to the terminal so its own background shows. */
export interface Theme {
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
}

export const dark: Theme = {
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
};

export const light: Theme = {
  fg: '#171a21',
  muted: '#5b6474',
  faint: '#8b93a3',
  line: '#e2e5eb',
  raised: '#f1f3f6',
  panel: '#ffffff',
  accent: '#6366f1',
  accentFg: '#4f46e5',
  add: '#1a7f37',
  del: '#cf222e',
  warn: '#9a6700',
  addBg: '#e6ffec',
  delBg: '#ffebe9',
  cursor: '#e0e4ff',
  select: '#c7cbff',
};
