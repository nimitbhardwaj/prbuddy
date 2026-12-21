/** @jsxImportSource @opentui/react */
import { useRenderer } from '@opentui/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Side } from '@/core/diff';
import { reviewTime, riskOf } from '@/core/present';
import { AskPanel } from '@/tui/ask';
import { useCommand } from '@/tui/data';
import { type LineTarget, refText, useLineSelection } from '@/tui/lines';
import {
  authorName,
  bar,
  blank,
  commentMarkdown,
  diffRows,
  diffSquares,
  kindTag,
  markdownRows,
  pathSegs,
  type Row,
  type Seg,
  spread,
  tag,
  toneOf,
  widthOf,
  wrap,
} from '@/tui/rows';
import { type Args, dialogWidth, Pager, type Result, RowView, Tabs, useCursor, useKeys, useTui } from '@/tui/ui';

export type Review = Result<'review'>;
type Comment = Review['comments'][number];
export type Tab = 'brief' | 'walkthrough' | 'files';
type Panel = 'comments' | 'ask';
export interface FilesTarget {
  path: string;
  line?: number;
  side?: Side;
}

const short = (sha: string) => sha.slice(0, 7);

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

interface Card {
  label: string;
  value: Seg[];
  detail: string;
  tone: string;
}

/** Fact cards side by side, two or four to a line. */
function cardRows(cards: Card[], width: number, t: Theme): Row[] {
  const per = width >= 84 ? 4 : 2;
  const w = Math.floor((Math.min(width, 128) - 4 - (per - 1) * 2) / per);
  const rows: Row[] = [];
  for (let i = 0; i < cards.length; i += per) {
    const line = (content: (c: Card) => Seg[]) =>
      rows.push({
        segs: cards
          .slice(i, i + per)
          .flatMap((c) => [
            { text: '  ' },
            { text: '▌ ', fg: c.tone, bg: t.raised },
            ...spread(content(c), [], w - 2).map((s) => ({ ...s, bg: t.raised })),
          ]),
      });
    line((c) => [{ text: c.label, fg: t.muted }]);
    line((c) => c.value);
    line((c) => [{ text: c.detail, fg: t.muted }]);
    rows.push(blank());
  }
  return rows;
}

/** The Brief: the facts as cards, what needs care, then the agent's brief. */
function briefRows(r: Review, width: number, t: Theme): Row[] {
  const sum = (files: File[], f: (x: File) => number) => files.reduce((n, x) => n + f(x), 0);
  const add = sum(r.files, (f) => f.additions);
  const del = sum(r.files, (f) => f.deletions);
  const lines = sum(
    r.files.filter((f) => !f.skipped),
    (f) => f.additions + f.deletions,
  );
  const risk = riskOf(r.brief);
  const riskTone = risk === 'high' ? t.del : risk === 'medium' ? t.warn : t.add;
  const suggestions = r.comments.filter((c) => c.source === 'suggestion' && c.status !== 'dismissed');
  const kinds = Object.entries(Object.groupBy(suggestions, (c) => c.suggestion?.kind ?? 'other'));
  const skipped = Object.keys(r.meta.skipped).length;
  const rows = [
    blank(),
    ...cardRows(
      [
        {
          label: 'Risk',
          value: [{ text: risk ? risk.replace(/^./, (c) => c.toUpperCase()) : 'Not rated', bold: true, fg: riskTone }],
          detail: risk ? 'see Risk below' : '',
          tone: riskTone,
        },
        {
          label: 'Size',
          value: [
            { text: `+${add} `, bold: true, fg: t.add },
            { text: `−${del}  `, bold: true, fg: t.del },
            ...diffSquares(add, del, t),
          ],
          detail: `${r.files.length} files${skipped ? `, ${skipped} skipped` : ''}`,
          tone: t.accent,
        },
        {
          label: 'Time',
          value: [{ text: `≈ ${reviewTime(lines)}`, bold: true }],
          detail: 'to review',
          tone: t.accent,
        },
        {
          label: 'Suggestions',
          value: [{ text: String(suggestions.length), bold: true }],
          detail: kinds.map(([kind, list]) => `${list?.length} ${kind}`).join(', ') || 'none',
          tone: kinds.some(([kind]) => kind === 'bug') ? t.del : t.accent,
        },
      ],
      width,
      t,
    ),
  ];
  const note = (label: string, fg: string, bg: string, text: string) => {
    const head: Seg[] = [{ text: '  ' }, tag(label, fg, bg), { text: ' ' }];
    const pad = ' '.repeat(widthOf(head));
    for (const segs of wrap([...head, { text, fg: t.muted }], width - 2, pad)) rows.push({ segs });
  };
  const { since, rulesEdited, injection } = r.meta;
  if (since?.files.length)
    note(
      'NEW',
      t.accentFg,
      t.accentBg,
      `${since.files.length} files changed since ${short(since.headSha)}: S in Files`,
    );
  if (rulesEdited) note('RULES', t.warn, t.warnBg, 'This change edits REVIEW.md, the rules for reviewing it');
  for (const h of injection) note('AIMED AT AI?', t.warn, t.warnBg, `${h.where}: ${h.text}`);
  note('AI', t.accentFg, t.accentBg, 'Written by AI. The diff in Files is the source of truth.');
  return [...rows, blank(), ...markdownRows(r.brief, { width, theme: t, title: r.meta.title })];
}

function Brief({
  review,
  height,
  width,
  active,
  go,
  focus,
}: {
  review: Review;
  height: number;
  width: number;
  active: boolean;
  go: (tab: Tab) => void;
  focus: () => void;
}) {
  const { theme } = useTui();
  const rows = useMemo(() => briefRows(review, width, theme), [review, width, theme]);
  // Nothing here to put a cursor on: the keys move the page itself.
  const cur = useCursor(Math.max(1, rows.length - height + 1), 1, height);
  useKeys('brief', { ...cur.motions, enter: () => go('walkthrough') });
  if (!active) return null;
  return (
    <Pager
      rows={rows}
      top={cur.cursor}
      cursor={-1}
      height={height}
      width={width}
      scrollbar
      onWheel={(by) => cur.to(cur.cursor + by)}
      onPick={focus}
    />
  );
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
  /** Moves the keys here from the side panel. */
  focus: () => void;
}

type Stop = Review['walkthrough']['stops'][number];

/** The bar above a stop's code: where it is, how far along you are, and the agent's caption. */
function stopHead(stop: Stop, s: { at: string; done: boolean; width: number }, t: Theme): Row[] {
  const edge: Seg = { text: '▌ ', fg: s.done ? t.add : t.accent };
  const range = stop.end === stop.start ? `:${stop.start}` : `:${stop.start}-${stop.end}`;
  const state = s.done ? tag('✓ READ', t.add, t.addTag) : { text: '○ unread ', fg: t.muted };
  return [
    {
      segs: spread(
        [edge, ...pathSegs(stop.path, t), { text: range, fg: t.accentFg }],
        [{ text: `${s.at}  `, fg: t.faint }, state, { text: ' ' }],
        s.width - 1,
      ),
      bg: t.raised,
      ref: { kind: 'stop', id: stop.id, path: stop.path, start: stop.start, end: stop.end },
    },
    ...commentMarkdown(stop.caption, s.width - 4, t).map((row) => ({ segs: [edge, ...row.segs], bg: t.raised })),
  ];
}

function Walkthrough({ review, height, width, active, focused, actions, ask, openFile, focus }: PaneProps) {
  const { theme: t, open } = useTui();
  const read = useMemo(() => new Set(review.progress.readStops), [review]);
  const { rows, stopAt } = useMemo(() => {
    const byLine = new Map(review.walkthrough.stops.map((s) => [s.line, s]));
    const total = review.walkthrough.stops.length;
    const out = markdownRows(review.walkthrough.markdown, {
      width,
      theme: t,
      title: review.meta.title,
      show: (block) => {
        const stop = byLine.get(block.position?.start.line ?? -1);
        if (!stop) return [];
        const file = review.files.find((f) => f.path === stop.path);
        const side: Side = file?.status === 'deleted' ? 'old' : 'new';
        const done = read.has(stop.id);
        const head = stopHead(
          stop,
          { at: `${review.walkthrough.stops.indexOf(stop) + 1} of ${total}`, done, width },
          t,
        );
        const body = file
          ? diffRows(file, review.comments, width - 1, t, { start: stop.start, end: stop.end, side })
          : [{ segs: [{ text: '  File not in the diff.', fg: t.muted }] }];
        return [...head, ...body];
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
  const stop = review.walkthrough.stops.find((s) => s.id === stopAt[cur.cursor]);
  const overall = review.comments.find((c) => !c.path && c.author === 'me' && c.status !== 'pushed');
  useKeys('walkthrough', {
    ...cur.motions,
    ...sel.keys,
    '}': (n) => cur.next(stopRows, 1, n),
    '{': (n) => cur.next(stopRows, -1, n),
    J: (n) => cur.next(stopRows, 1, n),
    K: (n) => cur.next(stopRows, -1, n),
    '] ]': (n) => cur.next(chapters, 1, n),
    '[ [': (n) => cur.next(chapters, -1, n),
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
      scrollbar
      onWheel={cur.scroll}
      onPick={(row) => {
        focus();
        cur.to(row);
      }}
    />
  );
}

const STATUS: Record<string, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };
type Theme = ReturnType<typeof useTui>['theme'];
type File = Review['files'][number];
const statusTone = (f: File, t: Theme) => (f.status === 'added' ? t.add : f.status === 'deleted' ? t.del : t.warn);

/** The bar above a file's diff: fold arrow, status, path, size and where you are with it. */
function fileHeader(f: File, s: { shown: boolean; reviewed: boolean; changed: boolean }, width: number, t: Theme): Row {
  const [fg, tagBg] =
    f.status === 'added' ? [t.add, t.addTag] : f.status === 'deleted' ? [t.del, t.delTag] : [t.warn, t.warnBg];
  return {
    segs: spread(
      [
        { text: s.shown ? '▾ ' : '▸ ', fg: t.accentFg },
        tag(f.status.toUpperCase(), fg, tagBg),
        { text: f.oldPath ? ` ${f.oldPath} →` : '', fg: t.faint },
        { text: ' ' },
        ...pathSegs(f.path, t),
      ],
      [
        { text: s.changed ? '• changed since last review  ' : '', fg: t.accentFg },
        { text: f.skipped ? `${f.skipped === 'review-md' ? 'skipped by REVIEW.md' : 'generated'}  ` : '', fg: t.faint },
        { text: `+${f.additions} `, fg: t.add },
        { text: `−${f.deletions} `, fg: t.del },
        ...diffSquares(f.additions, f.deletions, t),
        { text: s.reviewed ? '  ✓ reviewed ' : ' ', fg: t.add },
      ],
      width,
    ),
    bg: t.raised,
    ref: { kind: 'file', path: f.path },
  };
}

/** A file in the list beside the diff: its name, comments on it, and whether you're done with it. */
function fileRow(
  f: File,
  s: { on: boolean; done: boolean; changed: boolean; notes: number },
  width: number,
  t: Theme,
): Row {
  const quiet = s.done || f.skipped ? t.faint : t.muted;
  return {
    segs: spread(
      [
        { text: s.on ? '▌' : ' ', fg: t.accent },
        { text: `${STATUS[f.status] ?? 'M'} `, fg: statusTone(f, t) },
        { text: f.path.split('/').pop() ?? f.path, fg: s.on ? t.fg : quiet, bold: s.on },
      ],
      [
        { text: s.notes ? `${s.notes} ` : '', fg: t.accentFg },
        { text: s.done ? '✓ ' : s.changed ? '• ' : '  ', fg: s.done ? t.add : t.accentFg },
      ],
      width,
    ),
    bg: s.on ? t.raised : undefined,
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
  setTarget,
  focus,
}: PaneProps & { target: FilesTarget | null; setTarget: (t: FilesTarget | null) => void }) {
  const { theme: t, say } = useTui();
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [onlySince, setOnlySince] = useState(false);
  const changed = useMemo(() => new Set(review.meta.since?.files ?? []), [review]);
  const reviewed = useMemo(() => new Set(review.progress.reviewedFiles), [review]);
  const ordered = useMemo(() => {
    const fs = review.files.filter((f) => !onlySince || changed.size === 0 || changed.has(f.path));
    return [...fs.filter((f) => !f.skipped), ...fs.filter((f) => f.skipped)];
  }, [review, onlySince, changed]);
  const sideW = width >= 100 ? 30 : 0;
  const mainW = width - sideW;
  const isOpen = useCallback(
    (p: string, skipped: boolean) => folds[p] ?? (!reviewed.has(p) && !skipped),
    [folds, reviewed],
  );
  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const f of ordered) {
      const shown = isOpen(f.path, Boolean(f.skipped));
      out.push(fileHeader(f, { shown, reviewed: reviewed.has(f.path), changed: changed.has(f.path) }, mainW - 1, t));
      if (shown) out.push(...diffRows(f, review.comments, mainW - 1, t));
      out.push(blank());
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
  const hunks = rows.flatMap((r, i) => (r.ref?.kind === 'line' && rows[i - 1]?.ref?.kind !== 'line' ? [i] : []));
  // Folding moves rows, so the cursor's row number won't do: go to the file's header, or its line if that stays.
  const fold = (shown?: boolean) => {
    const f = ordered.find((x) => x.path === current);
    if (!f || isOpen(f.path, Boolean(f.skipped)) === shown) return;
    setFolds((x) => ({ ...x, [f.path]: shown ?? !isOpen(f.path, Boolean(f.skipped)) }));
    setTarget({ path: f.path });
  };
  const foldAll = (shown: boolean) => {
    const here = rows[cur.cursor]?.ref;
    setFolds(Object.fromEntries(ordered.map((f) => [f.path, shown])));
    if (current) setTarget(shown && here?.kind === 'line' ? here : { path: current });
  };

  // Go to the target once (a line opened from the walkthrough or a comment, or the file just folded), then drop it:
  // rows change later too (a new comment, a fold), and that must not pull the cursor back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs until the rows include the target
  useEffect(() => {
    if (!target) return;
    const f = ordered.find((x) => x.path === target.path);
    if (!f && onlySince) return setOnlySince(false);
    if (f && target.line && !isOpen(f.path, Boolean(f.skipped)))
      return setFolds((x) => ({ ...x, [target.path]: true }));
    const i = rows.findIndex(
      (r) =>
        r.ref?.kind === 'line' &&
        r.ref.path === target.path &&
        r.ref.line === target.line &&
        r.ref.side === (target.side ?? 'new'),
    );
    const head = rows.findIndex((r) => r.ref?.kind === 'file' && r.ref.path === target.path);
    if (i >= 0 || head >= 0) cur.to(i >= 0 ? i : head);
    setTarget(null);
  }, [target, rows]);

  useKeys('files', {
    ...cur.motions,
    ...sel.keys,
    J: (n) => cur.next(heads, 1, n),
    K: (n) => cur.next(heads, -1, n),
    '] f': (n) => cur.next(heads, 1, n),
    '[ f': (n) => cur.next(heads, -1, n),
    '] c': (n) => cur.next(hunks, 1, n),
    '[ c': (n) => cur.next(hunks, -1, n),
    x: () => {
      if (!current) return;
      setFolds(({ [current]: _, ...rest }) => rest); // marking reviewed folds it, unmarking unfolds it
      setTarget({ path: current });
      void actions.act('progress', reviewed.has(current) ? { unreviewed: current } : { reviewed: current });
    },
    'z a': () => fold(),
    'z o': () => fold(true),
    'z c': () => fold(false),
    'z R': () => foldAll(true),
    'z M': () => foldAll(false),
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
  const list = ordered.map((f) =>
    fileRow(
      f,
      {
        on: f.path === current,
        done: reviewed.has(f.path),
        changed: changed.has(f.path),
        notes: review.comments.filter((c) => c.path === f.path && !c.replyTo && c.status !== 'dismissed').length,
      },
      sideW - 1,
      t,
    ),
  );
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
                { text: ' ' },
                ...bar(reviewed.size, review.files.length, 8, t),
                {
                  text: ` ${reviewed.size}/${review.files.length} reviewed${onlySince ? ' · new' : ''}`,
                  fg: t.muted,
                },
              ],
            }}
            width={sideW - 1}
          />
          <RowView row={{ segs: [] }} width={sideW - 1} />
          <Pager
            rows={list}
            top={listTop}
            cursor={-1}
            height={height - 2}
            width={sideW - 1}
            onPick={(row) => {
              focus();
              setTarget({ path: ordered[row]?.path ?? '' });
            }}
          />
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
        scrollbar
        onWheel={cur.scroll}
        onPick={(row) => {
          focus();
          cur.to(row);
        }}
      />
    </box>
  );
}

type Filter = 'all' | 'draft' | 'kept' | 'github';
const FILTERS: Filter[] = ['all', 'draft', 'kept', 'github'];

/** Rows per comment in the panel: who and where, two lines of it, and space between. */
const COMMENT = 4;

/** A comment in the panel: what and where, then the start of its text. */
function commentRows(c: Comment, on: boolean, width: number, t: Theme): Row[] {
  const edge: Seg[] = [{ text: on ? ' ▌ ' : ' │ ', fg: toneOf(c, t) }];
  const bg = on ? t.raised : undefined;
  const state = c.outdated ? 'outdated' : c.source === 'github' ? 'GitHub' : c.status;
  const where = c.path ? `${c.path.split('/').pop()}:${c.line}` : 'Overall';
  const body = commentMarkdown(c.body, width - 5, t).filter((r) => !r.gap);
  const line = (n: number): Row => {
    const segs = body[n]?.segs ?? [];
    return { segs: segs.length ? [...edge, ...segs, { text: n === 1 && body.length > 2 ? '…' : '' }] : [], bg };
  };
  return [
    {
      segs: spread(
        [
          ...edge,
          ...kindTag(c, t),
          { text: where, bold: true },
          { text: c.suggestion ? '' : `  ${authorName(c)}`, fg: t.muted },
        ],
        [{ text: `${state} `, fg: c.status === 'kept' || c.status === 'pushed' ? t.add : t.faint }],
        width,
      ),
      bg,
    },
    line(0),
    line(1),
    blank(),
  ];
}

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
  const { api, theme: t, open, say, width: screen } = useTui();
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
  const cur = useCursor(shown.length, Math.floor((height - 2) / COMMENT));
  const c = shown[cur.cursor];
  const rows = shown.flatMap((x, n) => commentRows(x, focused && n === cur.cursor, width, t));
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
  /** Text about to be posted, as it is: Markdown source, every line of it. */
  const posted = (title: string, body: string): Row[] => [
    { segs: [{ text: title, bold: true, fg: t.accentFg }] },
    ...body
      .split('\n')
      .flatMap((l) => wrap([{ text: `  ${l}` }], dialogWidth(screen) - 1, '  ').map((segs) => ({ segs }))),
    blank(),
  ];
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
        ...(r.review.body ? posted('Review body', r.review.body) : []),
        ...r.review.comments.flatMap((x) => posted(`${x.path}:${x.line}`, x.body)),
        ...r.replies.flatMap((x) => posted('Reply', x.body)),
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
  const filters = FILTERS.map((f) => (f === filter ? tag(f, t.accentFg, t.accentBg) : { text: ` ${f} `, fg: t.muted }));
  return (
    <box flexDirection="column">
      <RowView
        row={{ segs: [{ text: ' ' }, ...filters] }}
        width={width}
        onClick={(column) => {
          let end = 1;
          const hit = FILTERS.find((_, i) => {
            end += widthOf(filters.slice(i, i + 1));
            return column < end;
          });
          if (hit) setFilter(hit);
        }}
      />
      <RowView row={{ segs: [] }} width={width} />
      <Pager
        rows={rows.length ? rows : [{ segs: [{ text: '  No comments here yet.', fg: t.muted }] }]}
        top={cur.top * COMMENT}
        cursor={-1}
        height={height - 2}
        width={width}
        onWheel={(by) => cur.to(cur.cursor + Math.sign(by))}
        onPick={(row) => {
          const n = Math.floor(row / COMMENT);
          const hit = shown[n];
          cur.to(n);
          if (hit) jump(hit);
        }}
      />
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
  const [asking, setAsking] = useState(false);
  const actions = useActions(id, reload);
  const sideW = Math.max(36, Math.min(70, Math.floor(width * 0.36)));
  const panelW = panel ? sideW : 0;
  const mainW = width - panelW;
  // Title, details, tabs and their line; with room to spare, a blank row above.
  const roomy = height >= 30;
  const bodyH = height - (roomy ? 6 : 5);
  const go = (next: Tab) => {
    setTab(next);
    setFocus('main');
  };
  const openFile = (tg: FilesTarget) => {
    setTarget(tg);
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
  const { commits, total } = meta.aiAssisted;
  const count = (done: number, all: number) => `${done}/${all}`;
  const items = [
    { key: 'brief', label: 'Brief' },
    {
      key: 'walkthrough',
      label: 'Walkthrough',
      count: count(data.progress.readStops.length, data.walkthrough.stops.length),
    },
    { key: 'files', label: 'Files', count: count(data.progress.reviewedFiles.length, data.files.length) },
  ];
  const notes = data.comments.filter((c) => !c.replyTo && c.status !== 'dismissed').length;
  const pickPanel = (key: string) => {
    setPanel(key as Panel);
    setFocus('panel');
  };
  const props = {
    review: data,
    height: bodyH,
    width: mainW,
    focused: focus === 'main',
    actions,
    ask,
    openFile,
    focus: () => setFocus('main'),
  };
  return (
    <box flexDirection="column" width={width} height={height - 1}>
      {roomy && <RowView row={{ segs: [] }} width={width} />}
      <RowView
        row={{
          segs: spread(
            [
              { text: '  ' },
              meta.pr ? tag(`PR #${meta.pr.number}`, t.onAccent, t.accent) : tag('BRANCH', t.onAccent, t.accent),
              { text: `  ${meta.title}`, bold: true },
            ],
            commits ? [tag(`AI-assisted: ${commits} of ${total} commits`, t.accentFg, t.accentBg), { text: '  ' }] : [],
            width,
          ),
        }}
        width={width}
      />
      <RowView
        row={{
          segs: [
            { text: `  ${meta.headRef}`, fg: t.accentFg },
            { text: ' → ', fg: t.faint },
            { text: meta.baseRef, fg: t.muted },
            { text: `  ${short(meta.headSha)}`, fg: t.faint },
          ],
        }}
        width={width}
      />
      <box flexDirection="row" height={2}>
        <box width={mainW} flexDirection="column">
          <Tabs items={items} current={tab} width={mainW} onPick={(k) => go(k as Tab)} />
        </box>
        {panel && (
          <box width={panelW} flexDirection="column">
            <Tabs
              items={[
                { key: 'comments', label: 'Comments', count: String(notes) },
                { key: 'ask', label: 'Ask', count: asking ? '●' : undefined },
              ]}
              current={panel}
              width={panelW}
              onPick={pickPanel}
            />
          </box>
        )}
      </box>
      <box flexDirection="row" height={bodyH}>
        <box width={mainW} flexDirection="column">
          <Brief review={data} height={bodyH} width={mainW} active={tab === 'brief'} go={go} focus={props.focus} />
          <Walkthrough {...props} active={tab === 'walkthrough'} />
          <Files {...props} active={tab === 'files'} target={target} setTarget={setTarget} />
        </box>
        <box
          visible={panel !== null}
          width={panelW}
          flexDirection="column"
          border={['left']}
          borderColor={focus === 'panel' ? t.accent : t.line}
        >
          {panel === 'comments' && (
            <CommentsPanel
              review={data}
              height={bodyH}
              width={panelW - 1}
              focused={focus === 'panel'}
              actions={actions}
              reload={reload}
              jump={jump}
            />
          )}
          <AskPanel
            review={data}
            height={bodyH}
            width={sideW - 1}
            active={panel === 'ask'}
            focused={focus === 'panel'}
            focus={() => setFocus('panel')}
            anchor={anchor}
            clearAnchor={() => setAnchor(null)}
            reload={reload}
            openFile={openFile}
            onBusy={setAsking}
          />
        </box>
      </box>
    </box>
  );
}
