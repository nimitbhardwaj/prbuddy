/** @jsxImportSource @opentui/react */
import { useMemo, useState } from 'react';
import { useCommand, withConsent } from '@/tui/data';
import { bar, diffSquares, type Row, type Seg, spread, tag } from '@/tui/rows';
import type { Theme } from '@/tui/theme';
import type { Args } from '@/tui/ui';
import {
  Frame,
  keyHints,
  type Modal,
  Pager,
  type Result,
  RowView,
  Tabs,
  useCursor,
  useKeys,
  useSpinner,
  useTui,
} from '@/tui/ui';

interface Item {
  id: string;
  title: string;
  sub: string;
  headSha: string;
  /** Lines added and removed (PRs only: git doesn't know a branch's base here). */
  stat?: [number, number];
  target: Args<'generate'>;
}

const TABS = ['requested', 'open', 'branches'] as const;
type Tab = (typeof TABS)[number];
const LABEL: Record<Tab, string> = { requested: 'Requested from you', open: 'Open PRs', branches: 'Local branches' };

const consentRows: Row[] = [
  {
    segs: [
      { text: "prbuddy sends code from this repo (the diff, files the agent reads, your questions) to your agent's" },
    ],
  },
  { segs: [{ text: 'model provider, using your own agent login and settings. You are asked once per repo.' }] },
];

/** Consent before code goes to the agent: once per repo, as in the web UI. */
export const askConsent = (open: (m: Modal) => void) =>
  new Promise<boolean>((resolve) =>
    open({
      kind: 'confirm',
      title: 'Send code to your agent?',
      rows: consentRows,
      yes: 'agree',
      onYes: () => resolve(true),
      onNo: () => resolve(false),
    }),
  );

/** `3h ago`, for a list you scan. */
function ago(date: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(date)) / 60_000));
  if (minutes < 60) return minutes < 1 ? 'just now' : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days}d ago` : `${Math.round(days / 30)}mo ago`;
}

/** Rows per review: title, details, and space between. */
const CARD = 3;

type Saved = Result<'list'>['reviews'][number];

/** What there is to do with a review: a mark before its title, and its state on the right. */
function stateOf(
  i: Item,
  on: boolean,
  { saved: s, busy, spinner }: { saved?: Saved; busy?: string; spinner: string },
  t: Theme,
): { mark: Seg; right: Seg[] } {
  if (busy !== undefined)
    return {
      mark: { text: spinner, fg: t.accentFg },
      right: [{ text: (busy || 'Generating…').slice(0, 44), fg: t.accentFg }],
    };
  if (!s)
    return {
      mark: { text: '○', fg: t.faint },
      right: on ? keyHints([['R', 'generate']], t) : [{ text: 'no review yet', fg: t.faint }],
    };
  if (s.headSha !== i.headSha)
    return {
      mark: { text: '●', fg: t.warn },
      right: [...(on ? keyHints([['R', 'regenerate']], t) : []), tag('NEW COMMITS', t.warn, t.warnBg)],
    };
  const done = s.stops > 0 && s.read >= s.stops;
  return {
    mark: { text: done ? '✓' : '●', fg: done ? t.add : t.accentFg },
    right: [...bar(s.read, s.stops, 12, t), { text: `  Ready · ${s.read}/${s.stops} read`, fg: done ? t.add : t.fg }],
  };
}

/** A review in the list: title and state, then details and size, then space. */
function cardOf(i: Item, on: boolean, state: Parameters<typeof stateOf>[2], width: number, t: Theme): Row[] {
  const { mark, right } = stateOf(i, on, state, t);
  const edge: Seg = { text: on ? '▌ ' : '  ', fg: t.accent };
  const stat: Seg[] = i.stat
    ? [
        { text: `+${i.stat[0]} `, fg: t.add },
        { text: `−${i.stat[1]} `, fg: t.del },
        ...diffSquares(...i.stat, t),
        { text: '  ' },
      ]
    : [];
  const bg = on ? t.raised : undefined;
  return [
    { segs: spread([edge, mark, { text: ` ${i.title}`, bold: true }], [...right, { text: '  ' }], width), bg },
    { segs: spread([edge, { text: `  ${i.sub}`, fg: t.muted }], stat, width), bg },
    { segs: [] },
  ];
}

/** What to say when there is nothing to list. */
function emptyRows(list: { data?: Result<'list'> | null; error?: string | null }, tab: Tab, t: Theme): Row[] {
  const row = (text: string, fg = t.muted): Row => ({ segs: [{ text: `  ${text}`, fg }] });
  if (list.error) return [row(`Couldn't load: ${list.error}`, t.del)];
  if (!list.data) return [row('Loading…')];
  const noGh = list.data.ghError && tab !== 'branches';
  return [
    row('Nothing here.'),
    ...(noGh ? [row('Pull requests need the GitHub CLI: run `gh auth login`. Branches still work.')] : []),
  ];
}

/** Stays mounted under an open review, so your place and running Generates are kept; each `visit` refreshes it. */
export function Home({ onOpen, visit }: { onOpen: (id: string) => void; visit: number }) {
  const { api, theme: t, width, height, open, say, quit } = useTui();
  const list = useCommand(api, 'list', {}, String(visit));
  const [tab, setTab] = useState<Tab>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<Record<string, string>>({});

  const groups = useMemo(() => {
    const d = list.data;
    if (!d) return null;
    const pr = (p: (typeof d.openPrs)[number]): Item => ({
      id: p.id,
      title: p.title,
      sub: `#${p.number} · ${p.author} · ${p.headRef} → ${p.baseRef}${p.isDraft ? ' · draft' : ''} · ${ago(p.updatedAt)}`,
      headSha: p.headSha,
      stat: [p.additions, p.deletions],
      target: { pr: String(p.number) },
    });
    return {
      requested: d.requested.map(pr),
      open: d.openPrs.map(pr),
      branches: d.branches.map(
        (b): Item => ({
          id: b.id,
          title: b.name,
          sub: `${b.untrustedSubject} · ${ago(b.updatedAt)}`,
          headSha: b.headSha,
          target: { branch: b.name },
        }),
      ),
    };
  }, [list.data]);
  // Until you pick a tab: the first one with something in it.
  const current: Tab = tab ?? (groups?.requested.length ? 'requested' : groups?.open.length ? 'open' : 'branches');
  const items = (groups?.[current] ?? []).filter((i) =>
    `${i.title} ${i.sub}`.toLowerCase().includes(query.toLowerCase()),
  );
  const saved = new Map((list.data?.reviews ?? []).map((r) => [r.id, r]));
  const running = Object.keys(busy).length;
  const spinner = useSpinner(running > 0);

  const logo = height >= 24;
  const bodyHeight = height - (logo ? 9 : 5);
  const cur = useCursor(items.length, Math.floor(bodyHeight / CARD));

  const rows = items.flatMap((i, n) =>
    cardOf(i, n === cur.cursor, { saved: saved.get(i.id), busy: busy[i.id], spinner }, width - 1, t),
  );

  const generate = async (i: Item) => {
    setBusy((b) => ({ ...b, [i.id]: '' }));
    try {
      const r = await withConsent(
        api,
        'generate',
        i.target,
        (e) =>
          setBusy((b) => ({
            ...b,
            [i.id]: e.type === 'tool' ? `${e.name} ${e.detail}` : e.type === 'status' ? e.text : (b[i.id] ?? ''),
          })),
        () => askConsent(open),
      );
      say(
        r.saved ? `Review ready: ${i.title} (enter to open)` : 'The agent finished without saving a review.',
        !r.saved,
      );
    } catch (err) {
      say((err as Error).message, true);
    } finally {
      setBusy(({ [i.id]: _, ...rest }) => rest);
      list.reload();
    }
  };

  const leave = () => {
    if (running === 0) return quit();
    const what = running === 1 ? 'A review is' : `${running} reviews are`;
    const rows: Row[] = [{ segs: [{ text: 'Quitting stops your agent; what it wrote so far is not saved.' }] }];
    open({ kind: 'confirm', title: `${what} still generating`, rows, yes: 'quit anyway', onYes: quit });
  };
  const item = items[cur.cursor];
  const openItem = (i: Item | undefined) =>
    i && (saved.has(i.id) ? onOpen(i.id) : say('No review yet: press R to generate one'));
  useKeys('home', {
    ...cur.motions,
    q: leave,
    enter: () => openItem(item),
    l: () => item && saved.has(item.id) && onOpen(item.id),
    o: () => item && saved.has(item.id) && onOpen(item.id),
    R: () => item && busy[item.id] === undefined && void generate(item),
    r: () => list.reload(),
    tab: () => setTab(TABS[(TABS.indexOf(current) + 1) % TABS.length]),
    'S-tab': () => setTab(TABS[(TABS.indexOf(current) + 2) % TABS.length]),
    'g t': () => setTab(TABS[(TABS.indexOf(current) + 1) % TABS.length]),
    'g T': () => setTab(TABS[(TABS.indexOf(current) + 2) % TABS.length]),
    '/': () => open({ kind: 'input', title: 'Filter', initial: query, onSubmit: setQuery }),
    esc: () => setQuery(''),
  });

  const tagline: Row[] = [
    { segs: [{ text: 'Understand a change before you judge it.', bold: true }] },
    { segs: [{ text: 'Your agent writes the story. You decide.', fg: t.muted }] },
  ];
  const empty = rows.length ? [] : emptyRows(list, current, t);
  return (
    <Frame>
      {logo && (
        <box flexDirection="row" height={4} paddingTop={1} paddingLeft={2} gap={4}>
          <ascii-font text="prbuddy" font="tiny" color={t.accentFg} backgroundColor={t.bg} />
          <Pager rows={tagline} top={0} cursor={-1} height={2} width={Math.max(10, width - 36)} />
        </box>
      )}
      <Tabs
        items={TABS.map((k) => ({ key: k, label: LABEL[k], count: String(groups?.[k].length ?? 0) }))}
        current={current}
        width={width}
        onPick={(k) => setTab(k as Tab)}
      />
      <RowView
        row={{
          segs: query
            ? [
                { text: `  filter: ${query}`, fg: t.accentFg },
                { text: '  esc clears', fg: t.faint },
              ]
            : [],
        }}
        width={width}
      />
      <Pager
        rows={empty.length ? empty : rows}
        top={empty.length ? 0 : cur.top * CARD}
        cursor={-1}
        height={bodyHeight}
        width={width}
        scrollbar
        onWheel={(by) => cur.to(cur.cursor + Math.sign(by))}
        onPick={(row) => {
          const n = Math.floor(row / CARD);
          if (n === cur.cursor) openItem(items[n]);
          else cur.to(n);
        }}
      />
    </Frame>
  );
}
