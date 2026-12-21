import { useNavigate } from '@tanstack/react-router';
import { Check, ChevronDown, ChevronRight, Columns2, Filter, MessageSquare, Rows2, SkipForward } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInView } from 'react-intersection-observer';
import { tinykeys } from 'tinykeys';
import { useShallow } from 'zustand/react/shallow';
import { FileDiff, type LineFocus } from '~/components/file-diff';
import { Button, cx, Diffstat, Empty } from '~/components/ui';
import type { Comment, ReviewData, ReviewFile } from '~/lib';
import { useReview, useReviewAction } from '~/queries';
import { isTyping } from '~/router';
import { useUi } from '~/store';

const STATUS: Record<ReviewFile['status'], [string, string]> = {
  added: ['A', 'text-add'],
  modified: ['M', 'text-warn'],
  deleted: ['D', 'text-del'],
  renamed: ['R', 'text-accent-fg'],
};

function FileRow({
  f,
  selected,
  reviewed,
  changed,
  comments,
  onClick,
}: {
  f: ReviewFile;
  selected: boolean;
  reviewed: boolean;
  changed: boolean;
  comments: number;
  onClick: () => void;
}) {
  const [letter, color] = STATUS[f.status];
  const name = f.path.split('/').pop();
  const dir = f.path.slice(0, f.path.length - (name?.length ?? 0));
  return (
    <button
      type="button"
      onClick={onClick}
      title={f.path}
      className={cx(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]',
        selected ? 'bg-raised text-fg' : 'text-muted hover:bg-raised/50 hover:text-fg',
      )}
    >
      <span className={cx('w-3 shrink-0 font-mono text-[11px] font-semibold', color)}>{letter}</span>
      <span className="min-w-0 flex-1 truncate">
        <span className="text-faint">{dir}</span>
        {name}
      </span>
      {changed && <span title="Changed since your last review" className="size-1.5 shrink-0 rounded-full bg-accent" />}
      {comments > 0 && (
        <span className="flex items-center gap-0.5 text-[11px] text-faint">
          <MessageSquare size={11} />
          {comments}
        </span>
      )}
      {reviewed ? <Check size={13} className="shrink-0 text-add" /> : <Diffstat add={f.additions} del={f.deletions} />}
    </button>
  );
}

function FileList({
  review,
  selected,
  onSelect,
  changed,
  onlyChanged,
  onToggleChanged,
}: {
  review: ReviewData;
  selected?: string;
  onSelect: (path: string) => void;
  /** Files changed since the last review. */
  changed: Set<string>;
  onlyChanged: boolean;
  onToggleChanged: () => void;
}) {
  const [filter, setFilter] = useState('');
  const [showSkipped, setShowSkipped] = useState(false);
  const reviewed = new Set(review.progress.reviewedFiles);
  const counts = new Map<string, number>();
  for (const c of review.comments)
    if (c.path && !c.replyTo && c.status !== 'dismissed') counts.set(c.path, (counts.get(c.path) ?? 0) + 1);
  const match = (f: ReviewFile) =>
    f.path.toLowerCase().includes(filter.toLowerCase()) && (!onlyChanged || changed.has(f.path));
  const main = review.files.filter((f) => !f.skipped && match(f));
  const skipped = review.files.filter((f) => f.skipped && match(f));
  const row = (f: ReviewFile) => (
    <FileRow
      key={f.path}
      f={f}
      selected={f.path === selected}
      reviewed={reviewed.has(f.path)}
      changed={changed.has(f.path)}
      comments={counts.get(f.path) ?? 0}
      onClick={() => onSelect(f.path)}
    />
  );
  return (
    <div className="flex h-full flex-col">
      <label className="m-3 flex items-center gap-2 rounded-md border border-line bg-panel px-2 py-1.5 text-muted focus-within:border-accent/60">
        <Filter size={13} />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter files"
          className="w-full bg-transparent text-[13px] text-fg outline-none"
        />
      </label>
      <p className="flex items-center px-4 pb-1 text-[11px] text-faint">
        {reviewed.size}/{review.files.length} reviewed
        {changed.size > 0 && (
          <button
            type="button"
            aria-pressed={onlyChanged}
            onClick={onToggleChanged}
            className={cx(
              'ml-auto flex items-center gap-1 rounded px-1.5 py-0.5',
              onlyChanged ? 'bg-accent/15 text-accent-fg' : 'hover:text-muted',
            )}
          >
            <span className="size-1.5 rounded-full bg-accent" /> {changed.size} changed since last review
          </button>
        )}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {main.map(row)}
        {skipped.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setShowSkipped(!showSkipped)}
              className="mt-3 flex w-full items-center gap-1 px-2 py-1 text-[11px] uppercase tracking-wide text-faint hover:text-muted"
            >
              {showSkipped ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <SkipForward size={11} /> Skipped ({skipped.length})
            </button>
            {showSkipped &&
              skipped.map((f) => (
                <div key={f.path}>
                  {row(f)}
                  <p className="-mt-1 mb-1 pl-7 text-[10px] text-faint">
                    {f.skipped === 'review-md' ? 'skipped by REVIEW.md' : 'skipped (generated)'}
                  </p>
                </div>
              ))}
          </>
        )}
      </div>
    </div>
  );
}

/** About how tall a file's diff renders, so the page doesn't jump while diffs load. */
const estimate = (f: ReviewFile) => f.hunks.reduce((n, h) => n + 32 + h.lines.length * 20, 0) || 60;

const FileSection = memo(function FileSection({
  file,
  comments,
  reviewId,
  reviewed,
  changed,
  root,
  focus,
  onActive,
}: {
  file: ReviewFile;
  comments: Comment[];
  reviewId: string;
  reviewed: boolean;
  changed: boolean;
  root: HTMLElement | null;
  focus?: LineFocus;
  onActive: (path: string) => void;
}) {
  const mark = useReviewAction('progress', reviewId);
  // Reviewed and skipped files start folded, like GitHub's viewed files; the chevron overrides that.
  const [open, setOpen] = useState<boolean>();
  const shown = Boolean(focus) || (open ?? (!reviewed && !file.skipped));
  // The file whose section crosses the top of the scroller is the one you're reading.
  const { ref: band } = useInView({ root, rootMargin: '0px 0px -85% 0px', onChange: (v) => v && onActive(file.path) });
  // Parsing and highlighting is the expensive part: only for files near the viewport.
  const { ref, inView } = useInView({ root, rootMargin: '1200px 0px', triggerOnce: true });
  const render = inView || Boolean(focus);
  return (
    <section ref={band} data-file={file.path} className="mt-4 overflow-clip rounded-xl border border-line bg-panel">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <button
          type="button"
          aria-label={shown ? 'Collapse' : 'Expand'}
          onClick={() => setOpen(!shown)}
          className="text-faint hover:text-fg"
        >
          {shown ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <code className="min-w-0 truncate font-mono text-[13px]">
          {file.oldPath && <span className="text-faint">{file.oldPath} → </span>}
          {file.path}
        </code>
        {changed && (
          <span title="Changed since your last review" className="size-1.5 shrink-0 rounded-full bg-accent" />
        )}
        <Diffstat add={file.additions} del={file.deletions} />
        {file.skipped && (
          <span className="text-xs text-faint">
            ({file.skipped === 'review-md' ? 'skipped by REVIEW.md' : 'generated'})
          </span>
        )}
        <Button
          size="sm"
          className="ml-auto shrink-0"
          variant={reviewed ? 'outline' : 'primary'}
          onClick={() => {
            setOpen(undefined); // marking reviewed folds it, unmarking unfolds it
            mark.mutate(reviewed ? { unreviewed: file.path } : { reviewed: file.path });
          }}
        >
          <Check size={13} /> {reviewed ? 'Reviewed' : 'Mark reviewed'}
        </Button>
      </div>
      {shown && (
        <div ref={ref} style={render ? undefined : { height: estimate(file) }}>
          {render && <FileDiff file={file} comments={comments} reviewId={reviewId} focus={focus} />}
        </div>
      )}
    </section>
  );
});

/** Comments per file, reusing last render's array when a file's comments didn't change (keeps memo working). */
function useCommentsByFile(comments: Comment[] | undefined): Map<string, Comment[]> {
  const last = useRef(new Map<string, Comment[]>());
  return useMemo(() => {
    const next = new Map<string, Comment[]>();
    for (const c of comments ?? []) if (c.path) next.set(c.path, [...(next.get(c.path) ?? []), c]);
    for (const [path, list] of next) {
      const old = last.current.get(path);
      if (old?.length === list.length && old.every((c, i) => c === list[i])) next.set(path, old);
    }
    last.current = next;
    return next;
  }, [comments]);
}

const NO_COMMENTS: Comment[] = [];

/** Every changed file, one after another; diffs load as you scroll to them. */
export function FilesPage({
  id,
  path,
  line,
  end,
  side = 'new',
  since = false,
}: {
  id: string;
  path?: string;
  line?: number;
  end?: number;
  side?: 'new' | 'old';
  since?: boolean;
}) {
  const { data } = useReview(id);
  const navigate = useNavigate();
  const { diffMode, set, focus } = useUi(useShallow((s) => ({ diffMode: s.diffMode, set: s.set, focus: s.focus })));
  const mark = useReviewAction('progress', id);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [active, setActive] = useState(path);
  const byFile = useCommentsByFile(data?.comments);
  const changed = useMemo(() => new Set(data?.meta.since?.files ?? []), [data]);
  const onlyChanged = since && changed.size > 0;
  const ordered = useMemo(() => {
    const files = (data?.files ?? []).filter((f) => !onlyChanged || changed.has(f.path));
    return [...files.filter((f) => !f.skipped), ...files.filter((f) => f.skipped)];
  }, [data, onlyChanged, changed]);
  const current = ordered.find((f) => f.path === active) ?? ordered[0];
  const reviewed = new Set(data?.progress.reviewedFiles ?? []);
  const lineFocus = useMemo(() => (line ? { line, endLine: end, side } : undefined), [line, end, side]);

  const scrollTo = useCallback(
    (p: string) => {
      const el = [...(root?.querySelectorAll<HTMLElement>('[data-file]') ?? [])].find((x) => x.dataset.file === p);
      el?.scrollIntoView({ block: 'start' });
    },
    [root],
  );
  const select = (p: string, only = onlyChanged) => {
    setActive(p);
    scrollTo(p);
    void navigate({ to: '/r/$id/files', params: { id }, search: { path: p, ...(only ? { since: true } : {}) } });
  };

  // Opened on a file (a link, a comment): go there. With a line, the diff scrolls to the line itself.
  useEffect(() => {
    if (path && !line) scrollTo(path);
  }, [path, line, scrollTo]);

  useEffect(() => {
    if (line && path) set({ anchor: `${path}:${line}` });
  }, [line, path, set]);

  useEffect(() => {
    const i = ordered.findIndex((f) => f.path === current?.path);
    const guard = (fn: () => void) => (e: KeyboardEvent) => !isTyping(e) && fn();
    const at = (n: number) => ordered[Math.max(0, Math.min(ordered.length - 1, n))];
    return tinykeys(window, {
      n: guard(() => {
        const f = at(i + 1);
        if (f) select(f.path);
      }),
      p: guard(() => {
        const f = at(i - 1);
        if (f) select(f.path);
      }),
      v: guard(
        () =>
          current &&
          mark.mutate(reviewed.has(current.path) ? { unreviewed: current.path } : { reviewed: current.path }),
      ),
      s: guard(() => set({ diffMode: useUi.getState().diffMode === 'split' ? 'unified' : 'split' })),
    });
  });

  if (!data) return null;
  if (!current) return <Empty title="No changed files" />;
  return (
    <div className="flex h-full">
      {!focus && (
        <aside className="w-72 shrink-0 border-r border-line bg-panel/40">
          <FileList
            review={data}
            selected={current.path}
            onSelect={select}
            changed={changed}
            onlyChanged={onlyChanged}
            onToggleChanged={() => select(current.path, !onlyChanged)}
          />
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs text-faint">
          <span>
            {ordered.length} files · {reviewed.size} reviewed
          </span>
          <span className="hidden lg:inline">
            · + beside a line to comment (drag the line numbers for a range) · n/p file · v reviewed · s split
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => set({ diffMode: diffMode === 'split' ? 'unified' : 'split' })}
          >
            {diffMode === 'split' ? <Rows2 size={13} /> : <Columns2 size={13} />}{' '}
            {diffMode === 'split' ? 'Unified' : 'Split'}
          </Button>
        </div>
        {/* No top padding: a sticky file header must pin to the very top, or code shows in the gap above it. */}
        <div ref={setRoot} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {ordered.map((f) => (
            <FileSection
              key={f.path}
              file={f}
              comments={byFile.get(f.path) ?? NO_COMMENTS}
              reviewId={id}
              reviewed={reviewed.has(f.path)}
              changed={changed.has(f.path)}
              root={root}
              focus={f.path === path ? lineFocus : undefined}
              onActive={setActive}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
