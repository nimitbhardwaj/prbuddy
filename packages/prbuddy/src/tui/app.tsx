/** @jsxImportSource @opentui/react */
import type { ThemeMode } from '@opentui/core';
import { useKeyboard, useRenderer, useTerminalDimensions } from '@opentui/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Home } from '@/tui/home';
import { ReviewScreen } from '@/tui/review';
import { blank, type Row, spread, tag } from '@/tui/rows';
import { dark, light } from '@/tui/theme';
import {
  keyHints,
  type Modal,
  ModalView,
  press,
  RowView,
  type TuiApi,
  TuiContext,
  useKeyRouter,
  useKeys,
} from '@/tui/ui';

const HELP: [string, [string, string][]][] = [
  [
    'Everywhere',
    [
      ['j k  C-d C-u  C-f C-b', 'move, half page, page'],
      ['gg G  5G  H M L  zz', 'top, bottom, row 5, screen'],
      ['?', 'these keys'],
      [':', 'command line (:q, :qa, :help)'],
      ['q', 'back; quits on Home'],
      ['C-c', 'quit'],
    ],
  ],
  [
    'Home',
    [
      ['enter / l', 'open the review'],
      ['R', 'generate or regenerate with your agent'],
      ['tab  gt gT', 'next or previous list'],
      ['/', 'filter'],
      ['r', 'reload'],
    ],
  ],
  [
    'A review',
    [
      ['gb gw gf  tab', 'Brief, Walkthrough, Files'],
      ['space c / space a', 'Comments or Ask panel'],
      ['space p', 'show or hide the panel'],
      ['C-w w  C-h C-l', 'move between page and panel'],
      ['r', 'reload'],
    ],
  ],
  [
    'Walkthrough',
    [
      ['J K  { }', 'next or previous stop'],
      [']] [[', 'next or previous chapter'],
      ['x', 'mark the stop read'],
      ['V then c', 'comment on lines'],
      ['a', 'ask about the stop or lines'],
      ['enter', 'open in Files'],
      ['C', 'overall comment'],
    ],
  ],
  [
    'Files',
    [
      ['J K  ]f [f', 'next or previous file'],
      [']c [c', 'next or previous change'],
      ['x', 'mark the file reviewed'],
      ['V then c / c', 'comment on lines / this line'],
      ['a', 'ask about the lines'],
      ['za zo zc zR zM', 'fold files'],
      ['S', 'only files changed since your last review'],
    ],
  ],
  [
    'Comments panel',
    [
      ['enter', 'jump to it'],
      ['y d', 'keep, dismiss a suggestion'],
      ['e r D', 'edit, reply, delete'],
      ['f', 'filter'],
      ['P', 'push to GitHub (export for a branch)'],
      ['U', 'pull from GitHub'],
    ],
  ],
  [
    'Ask panel / dialogs',
    [
      ['i  enter', 'write a question (enter sends)'],
      ['o  2o', 'open the first, second code reference'],
      ['x', 'ask about the whole change, not the lines'],
      ['n  [ ]', 'new thread, switch threads'],
      ['C-s', 'save a comment'],
      ['esc', 'cancel'],
    ],
  ],
];

/** The keys worth knowing on each screen, as many as fit in the bottom bar; `?` has the rest. */
const HINTS: Record<string, [string, string][]> = {
  home: [
    ['enter', 'open'],
    ['R', 'generate'],
    ['tab', 'next list'],
    ['/', 'filter'],
    ['q', 'quit'],
  ],
  brief: [
    ['enter', 'start the walkthrough'],
    ['tab', 'next tab'],
    ['space a', 'ask'],
    ['q', 'back'],
  ],
  walkthrough: [
    ['J K', 'next, previous stop'],
    ['x', 'mark read'],
    ['c', 'comment'],
    ['a', 'ask'],
    ['enter', 'open in Files'],
    ['q', 'back'],
  ],
  files: [
    ['J K', 'next, previous file'],
    ['x', 'mark reviewed'],
    ['c', 'comment'],
    ['V', 'select lines'],
    ['a', 'ask'],
    ['za', 'fold'],
    ['q', 'back'],
  ],
  comments: [
    ['enter', 'go to code'],
    ['y', 'keep'],
    ['d', 'dismiss'],
    ['e', 'edit'],
    ['r', 'reply'],
    ['P', 'push or export'],
    ['f', 'filter'],
    ['esc', 'back to page'],
  ],
  typing: [
    ['enter', 'send'],
    ['ctrl j', 'new line'],
    ['esc', 'stop typing'],
  ],
  ask: [
    ['enter', 'ask'],
    ['o', 'open the code'],
    ['x', 'ask about everything'],
    ['n', 'new thread'],
    ['[ ]', 'switch thread'],
    ['esc', 'back to page'],
  ],
};

function helpRows(t: typeof dark): Row[] {
  return HELP.flatMap(([title, keys]) => [
    { segs: [{ text: title, bold: true, fg: t.accentFg }] },
    ...keys.map(([k, what]) => ({
      segs: [
        { text: `  ${k.padEnd(24)}`, fg: t.fg },
        { text: what, fg: t.muted },
      ],
    })),
    blank(),
  ]);
}

export function App({ api, quit, theme: forced }: { api: TuiApi; quit: () => void; theme?: 'dark' | 'light' }) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  // The terminal reports its theme a moment after start, and again when it changes.
  const [mode, setMode] = useState<ThemeMode | null>(renderer.themeMode);
  useEffect(() => {
    renderer.on('theme_mode', setMode);
    return () => void renderer.off('theme_mode', setMode);
  }, [renderer]);
  const theme = (forced ?? mode) === 'light' ? light : dark;
  const [screen, setScreen] = useState<{ name: 'home' } | { name: 'review'; id: string }>({ name: 'home' });
  const [visit, setVisit] = useState(0);
  const [modal, open] = useState<Modal | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [scopes, setScopes] = useState<string[]>(['review', 'brief']);
  const say = useCallback((text: string, error?: boolean) => setStatus({ text, error }), []);
  const back = () => {
    if (screen.name === 'home') return press('home', 'q');
    setScreen({ name: 'home' });
    setVisit((n) => n + 1);
  };
  const ctx = useMemo(
    () => ({ api, theme, width, height, modal, open, say, quit }),
    [api, theme, width, height, modal, say, quit],
  );
  const help = () => open({ kind: 'view', title: 'Keys', rows: helpRows(theme) });
  const command = (cmd: string) => {
    const c = cmd.replace(/^:/, '').trim();
    if (['q', 'quit', 'q!', 'qa'].includes(c)) return c === 'q' ? back() : quit();
    if (['h', 'help'].includes(c)) return help();
    say(`Not a command: ${c}`, true);
  };
  // A message stays until the next key. Registered before the router, so a key's own message comes after.
  useKeyboard(() => setStatus(null));
  useKeys('global', {
    '?': help,
    ':': () => open({ kind: 'input', title: ':', onSubmit: command }),
    'C-c': quit,
  });
  useKeyRouter(screen.name === 'home' ? ['global', 'home'] : ['global', ...scopes], modal !== null);
  const here = modal?.kind === 'typing' ? 'typing' : screen.name === 'home' ? 'home' : (scopes.at(-1) ?? '');
  return (
    <TuiContext.Provider value={ctx}>
      <box width={width} height={height} flexDirection="column" backgroundColor={theme.bg}>
        <box height={height - 1} flexDirection="column">
          <box visible={screen.name === 'home'}>
            <Home onOpen={(id) => setScreen({ name: 'review', id })} visit={visit} />
          </box>
          {screen.name === 'review' && (
            <ReviewScreen key={screen.id} id={screen.id} onBack={back} onScopes={setScopes} />
          )}
        </box>
        <RowView
          row={{
            segs: status
              ? [
                  status.error ? tag('!', theme.del, theme.delTag) : tag('✓', theme.add, theme.addTag),
                  { text: ` ${status.text}`, fg: status.error ? theme.del : theme.fg },
                ]
              : spread([{ text: ' ' }, ...keyHints(HINTS[here] ?? [], theme)], keyHints([['?', 'keys']], theme), width),
            bg: theme.panel,
          }}
          width={width}
        />
        {modal && modal.kind !== 'typing' && <ModalView modal={modal} />}
      </box>
    </TuiContext.Provider>
  );
}
