/** @jsxImportSource @opentui/react */
import { useMemo, useState } from 'react';
import { useCommand, withConsent } from '@/tui/data';
import { blank, type Row } from '@/tui/rows';
import type { Args } from '@/tui/ui';
import { chip, Frame, Pager, useCursor, useKeys, useTui } from '@/tui/ui';

interface Item {
  id: string;
  title: string;
  sub: string;
  headSha: string;
  stat?: string;
  target: Args<'generate'>;
}

const TABS = ['requested', 'open', 'branches'] as const;
type Tab = (typeof TABS)[number];
const LABEL: Record<Tab, string> = { requested: 'Requested from you', open: 'Open PRs', branches: 'Local branches' };

/** Consent before code goes to the agent: once per repo, as in the web UI. */
export const consentRows = (): Row[] => [
  {
    segs: [
      { text: "prbuddy sends code from this repo (the diff, files the agent reads, your questions) to your agent's" },
    ],
  },
  { segs: [{ text: 'model provider, using your own agent login and settings. You are asked once per repo.' }] },
];

export function Home({ onOpen }: { onOpen: (id: string) => void }) {
  const { api, theme: t, width, height, open, say } = useTui();
  const list = useCommand(api, 'list', {}, 'list');
  const [tab, setTab] = useState<Tab>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<Record<string, string>>({});

  const groups = useMemo(() => {
    const d = list.data;
    if (!d) return null;
    const pr = (p: (typeof d.openPrs)[number]): Item => ({
      id: p.id,
      title: p.title,
      sub: `#${p.number} · ${p.author} · ${p.headRef} → ${p.baseRef}${p.isDraft ? ' · draft' : ''}`,
      headSha: p.headSha,
      stat: `+${p.additions} −${p.deletions}`,
      target: { pr: String(p.number) },
    });
    return {
      requested: d.requested.map(pr),
      open: d.openPrs.map(pr),
      branches: d.branches.map(
        (b): Item => ({
          id: b.id,
          title: b.name,
          sub: b.untrustedSubject,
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
  const bodyHeight = height - 6;
  const cur = useCursor(items.length, Math.floor(bodyHeight / 2));

  const rows: Row[] = items.flatMap((i) => {
    const s = saved.get(i.id);
    const state =
      busy[i.id] !== undefined
        ? chip(`⟳ ${busy[i.id] || 'Generating…'}`.slice(0, 40), t.accentFg)
        : !s
          ? chip('R generate', t.faint)
          : s.headSha !== i.headSha
            ? chip('New commits since review · R regenerate', t.warn)
            : chip(`Ready · ${s.read}/${s.stops} read`, t.add);
    const right = [...(i.stat ? [{ text: `${i.stat}  `, fg: t.faint }] : []), ...state];
    const used = right.reduce((n, s) => n + s.text.length, 0);
    return [
      {
        segs: [
          { text: '  ' },
          { text: i.title.slice(0, width - used - 6), bold: true },
          { text: ' '.repeat(Math.max(1, width - used - 4 - Math.min(i.title.length, width - used - 6))) },
          ...right,
        ],
      },
      { segs: [{ text: `  ${i.sub}`, fg: t.muted }] },
    ];
  });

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
        () =>
          new Promise((resolve) =>
            open({
              kind: 'confirm',
              title: 'Send code to your agent?',
              rows: consentRows(),
              yes: 'agree',
              onYes: () => resolve(true),
            }),
          ),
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

  const item = items[cur.cursor];
  useKeys('home', {
    ...cur.motions,
    enter: () => item && (saved.has(item.id) ? onOpen(item.id) : say('No review yet: press R to generate one')),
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

  const tabs: Row = {
    segs: TABS.flatMap((k) => [
      {
        text: ` ${LABEL[k]} ${groups?.[k].length ?? 0} `,
        bold: k === current,
        fg: k === current ? t.fg : t.muted,
        bg: k === current ? t.raised : undefined,
      },
      { text: '  ' },
    ]),
  };
  const head: Row[] = [
    {
      segs: [
        { text: ' Reviews', bold: true },
        {
          text: '   pick a pull request or branch; your agent writes the brief and walkthrough, you decide',
          fg: t.muted,
        },
      ],
    },
    blank(),
    tabs,
    ...(query ? [{ segs: [{ text: ` filter: ${query}  (esc clears)`, fg: t.accentFg }] }] : [blank()]),
  ];
  const empty: Row[] = list.error
    ? [{ segs: [{ text: `  Couldn't load: ${list.error}`, fg: t.del }] }]
    : !list.data
      ? [{ segs: [{ text: '  Loading…', fg: t.muted }] }]
      : rows.length === 0
        ? [
            { segs: [{ text: '  Nothing here.', fg: t.muted }] },
            ...(list.data.ghError && current !== 'branches'
              ? [
                  {
                    segs: [
                      {
                        text: '  Pull requests need the GitHub CLI: run `gh auth login`. Branches still work.',
                        fg: t.muted,
                      },
                    ],
                  },
                ]
              : []),
          ]
        : [];
  return (
    <Frame>
      <Pager rows={head} top={0} cursor={-1} height={head.length} width={width} />
      {empty.length ? (
        <Pager rows={empty} top={0} cursor={-1} height={bodyHeight} width={width} />
      ) : (
        <Pager
          rows={rows}
          top={cur.top * 2}
          cursor={-1}
          height={bodyHeight}
          width={width}
          selected={[cur.cursor * 2, cur.cursor * 2 + 1]}
        />
      )}
    </Frame>
  );
}
