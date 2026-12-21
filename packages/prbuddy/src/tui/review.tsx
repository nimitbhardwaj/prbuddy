/** @jsxImportSource @opentui/react */
import { useRenderer } from '@opentui/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Side } from '@/core/diff';
import { reviewTime, riskOf } from '@/core/present';
import { useCommand, withConsent } from '@/tui/data';
import { consentRows } from '@/tui/home';
import { type LineTarget, refText, useLineSelection } from '@/tui/lines';
import { authorName, blank, diffRows, markdownRows, type Row, type Seg } from '@/tui/rows';
import { type Args, chip, Pager, type Result, RowView, useCursor, useKeys, useTui } from '@/tui/ui';

type Review = Result<'review'>;
type Comment = Review['comments'][number];
export type Tab = 'brief' | 'walkthrough' | 'files';
type Panel = 'comments' | 'ask';
export interface FilesTarget {
  path: string;
  line?: number;
  side?: Side;
}

const short = (sha: string) => sha.slice(0, 7);
const repeat = (n: number, f: () => void) => {
  for (let i = 0; i < n; i++) f();
};

/** Shared by the tabs: run a command that changes the review, then reload it. */
function useActions(id: string, reload: () => void) {
  const { api, say, open } = useTui();
  const act = async <
    N extends
      | 'comment add'
      | 'comment edit'
      | 'comment reply'
      | 'comment keep'
      | 'comment dismiss'
      | 'comment rm'
      | 'progress',
  >(
    name: N,
    args: Omit<Args<N>, 'review'>,
  ) => {
    try {
      await api.call(name, { ...args, review: id } as Args<N>);
      reload();
    } catch (err) {
      say((err as Error).message, true);
    }
  };
  const comment = (t: LineTarget) =>
    open({
      kind: 'compose',
      title: `Comment on ${refText(t)}${t.side === 'old' ? ' (old)' : ''}`,
      onSubmit: (body) =>
        void act('comment add', {
          body,
          path: t.path,
          line: t.line,
          ...(t.endLine ? { endLine: t.endLine } : {}),
          side: t.side,
        }),
    });
  return { act, comment };
}

/** The Brief: facts as chips, then the agent's brief. */
function briefRows(r: Review, width: number, t: ReturnType<typeof useTui>['theme']): Row[] {
  const add = r.files.reduce((n, f) => n + f.additions, 0);
  const del = r.files.reduce((n, f) => n + f.deletions, 0);
  const reviewed = r.files.filter((f) => !f.skipped).reduce((n, f) => n + f.additions + f.deletions, 0);
  const risk = riskOf(r.brief);
  const suggestions = r.comments.filter((c) => c.source === 'suggestion' && c.status !== 'dismissed').length;
  const skipped = Object.keys(r.meta.skipped).length;
  const chips: Seg[] = [
    ...chip(`${r.files.length} files`, t.muted),
    { text: `+${add} `, fg: t.add },
    { text: `−${del}  `, fg: t.del },
    ...chip(`≈ ${reviewTime(reviewed)} to review`, t.muted),
    ...(r.meta.since?.files.length
      ? chip(`${r.meta.since.files.length} changed since ${short(r.meta.since.headSha)} (S in Files)`, t.accentFg)
      : []),
    ...(risk ? chip(`${risk} risk`, risk === 'high' ? t.del : risk === 'medium' ? t.warn : t.add) : []),
    ...chip(`${suggestions} suggestions`, t.accentFg),
    ...(skipped ? chip(`${skipped} skipped`, t.muted) : []),
    ...(r.meta.rulesEdited ? chip('Edits REVIEW.md', t.warn) : []),
    ...(r.meta.injection.length ? chip(`Possible AI-directed text (${r.meta.injection.length})`, t.warn) : []),
  ];
  const rows: Row[] = [{ segs: [{ text: ' ' }, ...chips] }, blank()];
  for (const h of r.meta.injection)
    rows.push({
      segs: [
        { text: `  ⚠ ${h.where}: `, fg: t.warn },
        { text: h.text, fg: t.muted },
      ],
    });
  if (r.meta.injection.length) rows.push(blank());
  rows.push(
    { segs: [{ text: '  🤖 Written by AI. The diff in Files is the source of truth.', fg: t.muted }] },
    blank(),
  );
  return [
    ...rows,
    ...markdownRows(r.brief, { width: width - 2, theme: t }).map((row) => ({
      ...row,
      segs: [{ text: ' ' }, ...row.segs],
    })),
  ];
}

function Brief({
  review,
  height,
  width,
  active,
  go,
}: {
  review: Review;
  height: number;
  width: number;
  active: boolean;
  go: (tab: Tab) => void;
}) {
  const { theme } = useTui();
  const rows = useMemo(() => briefRows(review, width, theme), [review, width, theme]);
  const cur = useCursor(rows.length, height);
  useKeys('brief', { ...cur.motions, enter: () => go('walkthrough') });
  if (!active) return null;
  return <Pager rows={rows} top={cur.top} cursor={cur.cursor} height={height} width={width} />;
}

interface PaneProps {
  review: Review;
  height: number;
  width: number;
  active: boolean;
  focused: boolean;
  actions: ReturnType<typeof useActions>;
  ask: (anchor: string) => void;
  openFile: (t: FilesTarget) => void;
}

function Walkthrough({ review, height, width, active, focused, actions, ask, openFile }: PaneProps) {
  const { theme: t, open } = useTui();
  const read = useMemo(() => new Set(review.progress.readStops), [review]);
  const { rows, stopAt } = useMemo(() => {
    const byLine = new Map(review.walkthrough.stops.map((s) => [s.line, s]));
    const out = markdownRows(review.walkthrough.markdown, {
      width,
      theme: t,
      show: (block) => {
        const stop = byLine.get(block.position?.start.line ?? -1);
        if (!stop) return [];
        const file = review.files.find((f) => f.path === stop.path);
        const side: Side = file?.status === 'deleted' ? 'old' : 'new';
        const done = read.has(stop.id);
        const head: Row = {
          segs: [
            { text: done ? ' ☑ ' : ' ☐ ', fg: done ? t.add : t.faint },
            { text: `${stop.path}:${stop.start}${stop.end !== stop.start ? `-${stop.end}` : ''}`, fg: t.accentFg },
            { text: `  ${stop.caption}`, fg: t.muted },
          ],
          bg: t.panel,
          ref: { kind: 'stop', id: stop.id, path: stop.path, start: stop.start, end: stop.end },
        };
        const body = file
          ? diffRows(file, review.comments, width, t, { start: stop.start, end: stop.end, side })
          : [{ segs: [{ text: '  File not in the diff.', fg: t.muted }] }];
        return [head, ...body];
      },
    });
    const at: (string | undefined)[] = [];
    let current: string | undefined;
    for (const row of out) {
      if (row.ref?.kind === 'heading') current = undefined;
      if (row.ref?.kind === 'stop') current = row.ref.id;
      at.push(current);
    }
    return { rows: out, stopAt: at };
  }, [review, width, t, read]);
  const cur = useCursor(rows.length, height);
  const sel = useLineSelection(rows, cur.cursor, (p) => review.files.find((f) => f.path === p));
  const stopRows = rows.flatMap((r, i) => (r.ref?.kind === 'stop' ? [i] : []));
  const chapters = rows.flatMap((r, i) => (r.ref?.kind === 'heading' && r.ref.depth <= 3 ? [i] : []));
  const next = (list: number[], dir: 1 | -1) => {
    const i = dir === 1 ? list.find((x) => x > cur.cursor) : list.findLast((x) => x < cur.cursor);
    if (i !== undefined) cur.to(i);
  };
  const stop = review.walkthrough.stops.find((s) => s.id === stopAt[cur.cursor]);
  const overall = review.comments.find((c) => !c.path && c.author === 'me' && c.status !== 'pushed');
  useKeys('walkthrough', {
    ...cur.motions,
    ...sel.keys,
    '}': (n) => repeat(n, () => next(stopRows, 1)),
    '{': (n) => repeat(n, () => next(stopRows, -1)),
    J: () => next(stopRows, 1),
    K: () => next(stopRows, -1),
    '] ]': () => next(chapters, 1),
    '[ [': () => next(chapters, -1),
    x: () => stop && void actions.act('progress', read.has(stop.id) ? { unread: stop.id } : { read: stop.id }),
    c: () => {
      const target = sel.target();
      if (target) actions.comment(target);
      sel.clear();
    },
    a: () => {
      const target = sel.target();
      sel.clear();
      if (target) ask(refText(target));
      else if (stop) ask(`${stop.path}:${stop.start}-${stop.end}`);
    },
    enter: () => {
      const r = rows[cur.cursor]?.ref;
      if (r?.kind === 'line') openFile({ path: r.path, line: r.line, side: r.side });
      else if (stop) openFile({ path: stop.path, line: stop.start });
    },
    C: () =>
      open({
        kind: 'compose',
        title: 'Overall comment (the review body on GitHub)',
        initial: overall?.body ?? '',
        onSubmit: (body) => void actions.act('comment add', { body }),
      }),
  });
  if (!active) return null;
  return (
    <Pager
      rows={rows}
      top={cur.top}
      cursor={cur.cursor}
      height={height}
      width={width}
      focused={focused}
      selected={sel.selected}
    />
  );
}

const STATUS: Record<string, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };
type Theme = ReturnType<typeof useTui>['theme'];
type File = Review['files'][number];
const statusTone = (f: File, t: Theme) => (f.status === 'added' ? t.add : f.status === 'deleted' ? t.del : t.warn);

/** The bar above a file's diff: fold arrow, status, path, size and where you are with it. */
function fileHeader(f: File, s: { shown: boolean; reviewed: boolean; changed: boolean }, t: Theme): Row {
  const why = f.skipped === 'review-md' ? 'skipped by REVIEW.md' : 'generated';
  return {
    segs: [
      { text: s.shown ? ' ▾ ' : ' ▸ ', fg: t.faint },
      { text: `${STATUS[f.status] ?? 'M'} `, fg: statusTone(f, t), bold: true },
      { text: f.oldPath ? `${f.oldPath} → ` : '', fg: t.faint },
      { text: f.path, bold: true },
      { text: `  +${f.additions}`, fg: t.add },
      { text: ` −${f.deletions}`, fg: t.del },
      { text: s.reviewed ? '  ✓ reviewed' : '', fg: t.add },
      { text: s.changed ? '  • changed since last review' : '', fg: t.accentFg },
      { text: f.skipped ? `  (${why})` : '', fg: t.faint },
    ],
    bg: t.panel,
    ref: { kind: 'file', path: f.path },
  };
}

function Files({
  review,
  height,
  width,
  active,
  focused,
  actions,
  ask,
  target,
}: PaneProps & { target: FilesTarget | null }) {
  const { theme: t, say } = useTui();
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [onlySince, setOnlySince] = useState(false);
  const changed = useMemo(() => new Set(review.meta.since?.files ?? []), [review]);
  const reviewed = useMemo(() => new Set(review.progress.reviewedFiles), [review]);
  const ordered = useMemo(() => {
    const fs = review.files.filter((f) => !onlySince || changed.size === 0 || changed.has(f.path));
    return [...fs.filter((f) => !f.skipped), ...fs.filter((f) => f.skipped)];
  }, [review, onlySince, changed]);
  const sideW = width >= 120 ? 34 : 0;
  const mainW = width - sideW;
  const isOpen = useCallback(
    (p: string, skipped: boolean) => folds[p] ?? (!reviewed.has(p) && !skipped),
    [folds, reviewed],
  );
  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const f of ordered) {
      const shown = isOpen(f.path, Boolean(f.skipped));
      out.push(fileHeader(f, { shown, reviewed: reviewed.has(f.path), changed: changed.has(f.path) }, t));
      if (shown) out.push(...diffRows(f, review.comments, mainW, t), blank());
    }
    return out;
  }, [ordered, isOpen, reviewed, changed, review, mainW, t]);
  const cur = useCursor(rows.length, height);
  const sel = useLineSelection(rows, cur.cursor, (p) => review.files.find((f) => f.path === p));
  const heads = rows.flatMap((r, i) => (r.ref?.kind === 'file' ? [i] : []));
  const fileAt = (i: number) => {
    const h = heads.findLast((x) => x <= i);
    const r = h === undefined ? undefined : rows[h]?.ref;
    return r?.kind === 'file' ? r.path : undefined;
  };
  const current = fileAt(cur.cursor);
  const next = (list: number[], dir: 1 | -1) => {
    const i = dir === 1 ? list.find((x) => x > cur.cursor) : list.findLast((x) => x < cur.cursor);
    if (i !== undefined) cur.to(i);
  };
  const hunks = rows.flatMap((r, i) => (r.ref?.kind === 'line' && rows[i - 1]?.ref?.kind !== 'line' ? [i] : []));

  // Opened on a file or a line (from the walkthrough, a comment or a link): go there, unfolding it.
  const targetKey = target && `${target.path}:${target.line ?? ''}:${target.side ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: targetKey is target by value
  useEffect(() => {
    if (!target) return;
    const f = ordered.find((x) => x.path === target.path);
    if (f && !isOpen(f.path, Boolean(f.skipped))) {
      setFolds((x) => ({ ...x, [target.path]: true }));
      return; // runs again once the rows include it
    }
    const i = rows.findIndex(
      (r) =>
        r.ref?.kind === 'line' &&
        r.ref.path === target.path &&
        r.ref.line === target.line &&
        r.ref.side === (target.side ?? 'new'),
    );
    const head = rows.findIndex((r) => r.ref?.kind === 'file' && r.ref.path === target.path);
    if (i >= 0 || head >= 0) cur.to(i >= 0 ? i : head);
  }, [targetKey, rows.length]);

  useKeys('files', {
    ...cur.motions,
    ...sel.keys,
    J: (n) => repeat(n, () => next(heads, 1)),
    K: (n) => repeat(n, () => next(heads, -1)),
    '] f': () => next(heads, 1),
    '[ f': () => next(heads, -1),
    '] c': () => next(hunks, 1),
    '[ c': () => next(hunks, -1),
    x: () =>
      current && void actions.act('progress', reviewed.has(current) ? { unreviewed: current } : { reviewed: current }),
    'z a': () =>
      current &&
      setFolds((x) => ({
        ...x,
        [current]: !isOpen(current, Boolean(review.files.find((f) => f.path === current)?.skipped)),
      })),
    'z o': () => current && setFolds((x) => ({ ...x, [current]: true })),
    'z c': () => current && setFolds((x) => ({ ...x, [current]: false })),
    'z R': () => setFolds(Object.fromEntries(ordered.map((f) => [f.path, true]))),
    'z M': () => setFolds(Object.fromEntries(ordered.map((f) => [f.path, false]))),
    S: () => (changed.size ? setOnlySince(!onlySince) : say('No files changed since the last review')),
    c: () => {
      const tg = sel.target();
      if (tg) actions.comment(tg);
      else say('Move to a diff line to comment');
      sel.clear();
    },
    a: () => {
      const tg = sel.target();
      sel.clear();
      ask(tg ? refText(tg) : (current ?? ''));
    },
  });
  if (!active) return null;
  const list: Row[] = ordered.map((f) => ({
    segs: [
      {
        text: ` ${STATUS[f.status] ?? 'M'} `,
        fg: f.status === 'added' ? t.add : f.status === 'deleted' ? t.del : t.warn,
      },
      { text: f.path.split('/').pop() ?? f.path, fg: f.path === current ? t.fg : t.muted, bold: f.path === current },
      {
        text: reviewed.has(f.path) ? ' ✓' : changed.has(f.path) ? ' •' : '',
        fg: reviewed.has(f.path) ? t.add : t.accentFg,
      },
    ],
    bg: f.path === current ? t.raised : undefined,
  }));
  const at = Math.max(
    0,
    ordered.findIndex((f) => f.path === current),
  );
  const listTop = Math.max(0, Math.min(at - Math.floor((height - 2) / 2), list.length - (height - 2)));
  return (
    <box flexDirection="row" height={height}>
      {sideW > 0 && (
        <box flexDirection="column" width={sideW} border={['right']} borderColor={t.line}>
          <RowView
            row={{
              segs: [
                {
                  text: ` ${reviewed.size}/${review.files.length} reviewed${onlySince ? ' · since' : ''}`,
                  fg: t.faint,
                },
              ],
            }}
            width={sideW - 1}
          />
          <RowView row={{ segs: [] }} width={sideW - 1} />
          <Pager rows={list} top={listTop} cursor={-1} height={height - 2} width={sideW - 1} />
        </box>
      )}
      <Pager
        rows={rows}
        top={cur.top}
        cursor={cur.cursor}
        height={height}
        width={mainW}
        focused={focused}
        selected={sel.selected}
      />
    </box>
  );
}

type Filter = 'all' | 'draft' | 'kept' | 'github';
const FILTERS: Filter[] = ['all', 'draft', 'kept', 'github'];

function CommentsPanel({
  review,
  height,
  width,
  focused,
  actions,
  reload,
  jump,
}: {
  review: Review;
  height: number;
  width: number;
  focused: boolean;
  actions: ReturnType<typeof useActions>;
  reload: () => void;
  jump: (c: Comment) => void;
}) {
  const { api, theme: t, open, say } = useTui();
  const renderer = useRenderer();
  const [filter, setFilter] = useState<Filter>('all');
  const id = review.meta.id;
  const shown = review.comments.filter(
    (c) =>
      !c.replyTo &&
      c.status !== 'dismissed' &&
      (filter === 'all' ||
        (filter === 'github'
          ? c.source === 'github'
          : c.source !== 'github' && (filter === 'draft' ? c.status === 'draft' : c.status === 'kept'))),
  );
  const cur = useCursor(shown.length, Math.floor((height - 2) / 3));
  const c = shown[cur.cursor];
  const rows: Row[] = shown.flatMap((x) => [
    {
      segs: [
        { text: ` ${x.path ? `${x.path.split('/').pop()}:${x.line}` : 'Overall'}`, fg: t.accentFg },
        { text: `  ${authorName(x)}`, bold: true },
        {
          text: `  ${x.source === 'suggestion' ? (x.suggestion?.kind ?? '') : ''}${x.status === 'draft' ? ' draft' : x.status === 'pushed' ? ' pushed' : ''}${x.outdated ? ' outdated' : ''}`,
          fg: t.faint,
        },
      ],
    },
    { segs: [{ text: ` ${x.body.split('\n')[0]}` }] },
    { segs: [{ text: ` ${x.body.split('\n')[1] ?? ''}`, fg: t.muted }] },
  ]);
  const push = async (force = false) => {
    try {
      await api.call('gh push', { review: id, force });
      say('Pending review created on GitHub: submit it there');
      reload();
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code === 'conflict' && !force)
        open({
          kind: 'confirm',
          title: 'New commits on the PR',
          rows: [{ segs: [{ text: e.message }] }],
          yes: 'push anyway',
          onYes: () => void push(true),
        });
      else say(e.message, true);
    }
  };
  const preview = async () => {
    try {
      if (!review.meta.pr) {
        const r = await api.call('export', { review: id });
        const copied = renderer.copyToClipboardOSC52(r.markdown);
        open({
          kind: 'view',
          title: copied ? 'Export (copied to the clipboard)' : 'Export',
          rows: r.markdown.split('\n').map((l) => ({ segs: [{ text: l }] })),
        });
        return;
      }
      const r = await api.call('gh push', { review: id, dryRun: true });
      const rows: Row[] = [
        { segs: [{ text: "This posts exactly what's below, as a pending review. It never approves.", fg: t.muted }] },
        ...(r.outdated.length
          ? [
              {
                segs: [
                  { text: `${r.outdated.length} outdated comment(s) stay here: their lines changed.`, fg: t.warn },
                ],
              },
            ]
          : []),
        blank(),
        ...(r.review.body ? [{ segs: [{ text: 'Review body: ', bold: true }, { text: r.review.body }] }] : []),
        ...r.review.comments.map((x) => ({
          segs: [{ text: `${x.path}:${x.line} `, fg: t.accentFg }, { text: x.body.split('\n')[0] ?? '' }],
        })),
        ...r.replies.map((x) => ({ segs: [{ text: 'Reply: ', fg: t.accentFg }, { text: x.body }] })),
      ];
      open({
        kind: 'confirm',
        title: `Push ${r.review.comments.length + r.replies.length} comment(s) to GitHub`,
        rows,
        yes: 'push',
        onYes: () => void push(),
      });
    } catch (err) {
      say((err as Error).message, true);
    }
  };
  useKeys('comments', {
    ...cur.motions,
    enter: () => c && jump(c),
    f: () => setFilter(FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length] ?? 'all'),
    y: () => c && void actions.act('comment keep', { id: c.id }),
    d: () => c && void actions.act('comment dismiss', { id: c.id }),
    D: () => c && void actions.act('comment rm', { id: c.id }),
    e: () =>
      c &&
      open({
        kind: 'compose',
        title: 'Edit comment',
        initial: c.body,
        onSubmit: (body) => void actions.act('comment edit', { id: c.id, body }),
      }),
    r: () =>
      c &&
      open({
        kind: 'compose',
        title: 'Reply',
        onSubmit: (body) => void actions.act('comment reply', { id: c.id, body }),
      }),
    P: () => void preview(),
    U: async () => {
      try {
        const r = await api.call('gh pull', { review: id });
        say(`${r.added} new GitHub comments`);
        reload();
      } catch (err) {
        say((err as Error).message, true);
      }
    },
  });
  const head: Row = {
    segs: FILTERS.flatMap((f) => [
      {
        text: ` ${f} `,
        fg: f === filter ? t.fg : t.faint,
        bold: f === filter,
        bg: f === filter ? t.raised : undefined,
      },
    ]),
  };
  return (
    <box flexDirection="column">
      <RowView row={head} width={width} />
      <RowView
        row={{
          segs: [
            {
              text: ` f filter · y keep · d dismiss · e edit · r reply · ${review.meta.pr ? 'P push · U pull' : 'P export'}`,
              fg: t.faint,
            },
          ],
        }}
        width={width}
      />
      {rows.length === 0 ? (
        <RowView row={{ segs: [{ text: ' No comments here yet.', fg: t.muted }] }} width={width} />
      ) : (
        <Pager
          rows={rows}
          top={cur.top * 3}
          cursor={-1}
          height={height - 2}
          width={width}
          selected={focused ? [cur.cursor * 3, cur.cursor * 3 + 2] : undefined}
        />
      )}
    </box>
  );
}

function AskPanel({
  review,
  height,
  width,
  anchor,
  reload,
}: {
  review: Review;
  height: number;
  width: number;
  anchor: string | null;
  reload: () => void;
}) {
  const { api, theme: t, open, say } = useTui();
  const [threadId, setThreadId] = useState<string | undefined>(review.threads.at(-1)?.id);
  const [pending, setPending] = useState<{ q: string; a: string; tool?: string } | null>(null);
  const thread = review.threads.find((x) => x.id === threadId);
  const rows = useMemo(() => {
    const out: Row[] = [];
    const messages = [
      ...(thread?.messages ?? []),
      ...(pending
        ? [
            { role: 'user', text: pending.q },
            { role: 'assistant', text: pending.a || '…' },
          ]
        : []),
    ];
    for (const m of messages) {
      if (m.role === 'user')
        out.push({ segs: [{ text: ' You: ', fg: t.accentFg, bold: true }, { text: m.text }] }, blank());
      else
        out.push(
          ...markdownRows(m.text, { width: width - 2, theme: t }).map((r) => ({
            ...r,
            segs: [{ text: ' ' }, ...r.segs],
          })),
          blank(),
        );
    }
    if (pending?.tool) out.push({ segs: [{ text: ` · ${pending.tool}`, fg: t.faint }] });
    if (out.length === 0)
      out.push(
        {
          segs: [
            {
              text: ' Ask your agent about this change. It sees the brief, the walkthrough and the diff,',
              fg: t.muted,
            },
          ],
        },
        { segs: [{ text: " and can read code at the reviewed commit. It can't edit anything.", fg: t.muted }] },
      );
    return out;
  }, [thread, pending, width, t]);
  const cur = useCursor(rows.length, height - 2);
  // Follow the answer as it streams in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the conversation grows
  useEffect(() => cur.to(rows.length - 1), [rows.length]);
  const send = async (q: string) => {
    setPending({ q, a: '' });
    try {
      const r = await withConsent(
        api,
        'ask',
        { review: review.meta.id, question: q, thread: threadId, anchor: anchor ?? undefined },
        (e) =>
          setPending(
            (p) =>
              p &&
              (e.type === 'text'
                ? { ...p, a: p.a + e.text, tool: undefined }
                : { ...p, tool: e.type === 'tool' ? `${e.name} ${e.detail}` : e.text }),
          ),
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
      setThreadId(r.threadId);
      reload();
    } catch (err) {
      say((err as Error).message, true);
    } finally {
      setPending(null);
    }
  };
  const ids = review.threads.map((x) => x.id);
  const question = () =>
    !pending &&
    open({
      kind: 'input',
      title: anchor ? `Ask about ${anchor}` : 'Ask about this change',
      onSubmit: (q) => void send(q),
    });
  useKeys('ask', {
    ...cur.motions,
    i: question,
    enter: question,
    n: () => setThreadId(undefined),
    ']': () => setThreadId(ids[Math.min(ids.length - 1, ids.indexOf(threadId ?? '') + 1)]),
    '[': () => setThreadId(ids[Math.max(0, ids.indexOf(threadId ?? '') - 1)]),
  });
  const title = thread
    ? `thread ${ids.indexOf(thread.id) + 1}/${ids.length}: ${thread.messages[0]?.text ?? ''}`
    : 'new thread';
  return (
    <box flexDirection="column">
      <RowView row={{ segs: [{ text: ` ${title}`, fg: t.muted }] }} width={width} />
      <RowView
        row={{ segs: [{ text: ` i ask${anchor ? ` about ${anchor}` : ''} · n new · [ ] threads`, fg: t.faint }] }}
        width={width}
      />
      <Pager rows={rows} top={cur.top} cursor={-1} height={height - 2} width={width} />
    </box>
  );
}

export function ReviewScreen({
  id,
  onBack,
  onScopes,
}: {
  id: string;
  onBack: () => void;
  onScopes: (s: string[]) => void;
}) {
  const { api, theme: t, width, height } = useTui();
  const { data, error, reload } = useCommand(api, 'review', { review: id }, id);
  const [tab, setTab] = useState<Tab>('brief');
  const [panel, setPanel] = useState<Panel | null>(width >= 110 ? 'comments' : null);
  const [focus, setFocus] = useState<'main' | 'panel'>('main');
  const [target, setTarget] = useState<FilesTarget | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const actions = useActions(id, reload);
  const panelW = panel ? Math.max(36, Math.min(70, Math.floor(width * 0.36))) : 0;
  const mainW = width - panelW;
  const bodyH = height - 4;
  const go = (next: Tab) => {
    setTab(next);
    setFocus('main');
  };
  const openFile = (tg: FilesTarget) => {
    setTarget({ ...tg });
    go('files');
  };
  const ask = (where: string) => {
    setAnchor(where || null);
    setPanel('ask');
    setFocus('panel');
  };
  const jump = (c: Comment) => {
    if (!c.path || !c.line) return;
    openFile({ path: c.path, line: c.endLine ?? c.line, side: c.side });
  };
  const tabs: Tab[] = ['brief', 'walkthrough', 'files'];
  const live = ['review', focus === 'panel' && panel ? panel : tab];
  // biome-ignore lint/correctness/useExhaustiveDependencies: by value
  useEffect(() => onScopes(live), [live.join()]);
  useKeys('review', {
    q: onBack,
    'g b': () => go('brief'),
    'g w': () => go('walkthrough'),
    'g f': () => go('files'),
    'g t': () => go(tabs[(tabs.indexOf(tab) + 1) % 3] ?? 'brief'),
    'g T': () => go(tabs[(tabs.indexOf(tab) + 2) % 3] ?? 'brief'),
    tab: () => go(tabs[(tabs.indexOf(tab) + 1) % 3] ?? 'brief'),
    'S-tab': () => go(tabs[(tabs.indexOf(tab) + 2) % 3] ?? 'brief'),
    'space c': () => {
      setPanel('comments');
      setFocus('panel');
    },
    'space a': () => {
      setPanel('ask');
      setFocus('panel');
    },
    'space p': () => {
      setPanel(panel ? null : 'comments');
      setFocus('main');
    },
    'C-w w': () => panel && setFocus(focus === 'main' ? 'panel' : 'main'),
    'C-w l': () => panel && setFocus('panel'),
    'C-w h': () => setFocus('main'),
    'C-l': () => panel && setFocus('panel'),
    'C-h': () => setFocus('main'),
    r: reload,
    ...(focus === 'panel' ? { esc: () => setFocus('main') } : {}),
  });
  if (!data)
    return (
      <RowView
        row={{
          segs: [
            { text: error ? ` Couldn't open this review: ${error}` : ' Loading review…', fg: error ? t.del : t.muted },
          ],
        }}
        width={width}
      />
    );
  const { meta } = data;
  const header: Row[] = [
    {
      segs: [
        { text: ' ← q  ', fg: t.faint },
        { text: meta.title, bold: true },
        { text: meta.pr ? ` #${meta.pr.number}` : '', fg: t.muted },
        {
          text: meta.aiAssisted.commits
            ? `   AI-assisted: ${meta.aiAssisted.commits} of ${meta.aiAssisted.total} commits`
            : '',
          fg: t.accentFg,
        },
      ],
    },
    { segs: [{ text: `      ${meta.headRef} → ${meta.baseRef} · ${short(meta.headSha)}`, fg: t.faint }] },
    {
      segs: [
        { text: ' ' },
        ...[
          ['brief', 'Brief', 'gb', ''],
          ['walkthrough', 'Walkthrough', 'gw', ` ${data.progress.readStops.length}/${data.walkthrough.stops.length}`],
          ['files', 'Files', 'gf', ` ${data.progress.reviewedFiles.length}/${data.files.length}`],
        ].flatMap(([key, label, keys, count]) => [
          { text: ` ${label}`, bold: key === tab, fg: key === tab ? t.fg : t.muted, underline: key === tab },
          { text: `${count} `, fg: t.faint },
          { text: `${keys}   `, fg: t.line },
        ]),
        ...(panel ? [{ text: `   panel: ${panel}${focus === 'panel' ? ' (focused, C-w w)' : ''}`, fg: t.faint }] : []),
      ],
      bg: t.panel,
    },
  ];
  const props = { review: data, height: bodyH, width: mainW, focused: focus === 'main', actions, ask, openFile };
  return (
    <box flexDirection="column" width={width} height={height - 1}>
      {header.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows
        <RowView key={i} row={row} width={width} />
      ))}
      <box flexDirection="row" height={bodyH}>
        <box width={mainW} flexDirection="column">
          <Brief review={data} height={bodyH} width={mainW} active={tab === 'brief'} go={go} />
          <Walkthrough {...props} active={tab === 'walkthrough'} />
          <Files {...props} active={tab === 'files'} target={target} />
        </box>
        {panel && (
          <box
            width={panelW}
            flexDirection="column"
            border={['left']}
            borderColor={focus === 'panel' ? t.accent : t.line}
          >
            {panel === 'comments' ? (
              <CommentsPanel
                review={data}
                height={bodyH}
                width={panelW - 1}
                focused={focus === 'panel'}
                actions={actions}
                reload={reload}
                jump={jump}
              />
            ) : (
              <AskPanel review={data} height={bodyH} width={panelW - 1} anchor={anchor} reload={reload} />
            )}
          </box>
        )}
      </box>
    </box>
  );
}
