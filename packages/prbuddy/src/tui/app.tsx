/** @jsxImportSource @opentui/react */
import { useRenderer, useTerminalDimensions } from '@opentui/react';
import { useCallback, useMemo, useState } from 'react';
import { Home } from '@/tui/home';
import { ReviewScreen } from '@/tui/review';
import { blank, type Row } from '@/tui/rows';
import { dark, light } from '@/tui/theme';
import { type Modal, ModalView, RowView, type TuiApi, TuiContext, useKeyRouter, useKeys } from '@/tui/ui';

const HELP: [string, [string, string][]][] = [
  [
    'Everywhere',
    [
      ['j k  C-d C-u  C-f C-b', 'move, half page, page'],
      ['gg G  5G  H M L  zz', 'top, bottom, row 5, screen'],
      ['?', 'these keys'],
      [':', 'command line (:q, :help, :b :w :f)'],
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
      ['i  enter', 'ask a question'],
      ['n  [ ]', 'new thread, switch threads'],
      ['C-s', 'save a comment'],
      ['esc', 'cancel'],
    ],
  ],
];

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
  const theme = (forced ?? renderer.themeMode) === 'light' ? light : dark;
  const [screen, setScreen] = useState<{ name: 'home' } | { name: 'review'; id: string }>({ name: 'home' });
  const [modal, open] = useState<Modal | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [scopes, setScopes] = useState<string[]>(['review', 'brief']);
  const say = useCallback((text: string, error?: boolean) => setStatus({ text, error }), []);
  const back = () => (screen.name === 'home' ? quit() : setScreen({ name: 'home' }));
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
  useKeys('global', {
    '?': help,
    ':': () => open({ kind: 'input', title: ':', onSubmit: command }),
    'C-c': quit,
    ...(screen.name === 'home' ? { q: quit } : {}),
  });
  useKeyRouter(screen.name === 'home' ? ['global', 'home'] : ['global', ...scopes], modal !== null);
  return (
    <TuiContext.Provider value={ctx}>
      <box width={width} height={height} flexDirection="column">
        <box height={height - 1} flexDirection="column">
          {screen.name === 'home' ? (
            <Home onOpen={(id) => setScreen({ name: 'review', id })} />
          ) : (
            <ReviewScreen key={screen.id} id={screen.id} onBack={back} onScopes={setScopes} />
          )}
        </box>
        <RowView
          row={{
            segs: status
              ? [{ text: ` ${status.text}`, fg: status.error ? theme.del : theme.accentFg }]
              : [
                  { text: ' prbuddy  ', bold: true, fg: theme.accentFg },
                  { text: '? keys · : command · q back', fg: theme.faint },
                ],
          }}
          width={width}
        />
        {modal && <ModalView modal={modal} />}
      </box>
    </TuiContext.Provider>
  );
}
