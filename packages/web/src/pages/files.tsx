import { useNavigate } from '@tanstack/react-router';
import { Check, ChevronDown, ChevronRight, Columns2, Filter, MessageSquare, Rows2, SkipForward } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { tinykeys } from 'tinykeys';
import { useShallow } from 'zustand/react/shallow';
import { FileDiff } from '~/components/file-diff';
import { Button, cx, Diffstat, Empty } from '~/components/ui';
import type { ReviewData, ReviewFile } from '~/lib';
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
  comments,
  onClick,
}: {
  f: ReviewFile;
  selected: boolean;
  reviewed: boolean;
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
}: {
  review: ReviewData;
  selected?: string;
  onSelect: (path: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [showSkipped, setShowSkipped] = useState(false);
  const reviewed = new Set(review.progress.reviewedFiles);
  const counts = new Map<string, number>();
  for (const c of review.comments)
    if (c.path && !c.replyTo && c.status !== 'dismissed') counts.set(c.path, (counts.get(c.path) ?? 0) + 1);
  const match = (f: ReviewFile) => f.path.toLowerCase().includes(filter.toLowerCase());
  const main = review.files.filter((f) => !f.skipped && match(f));
  const skipped = review.files.filter((f) => f.skipped && match(f));
  const row = (f: ReviewFile) => (
    <FileRow
      key={f.path}
      f={f}
      selected={f.path === selected}
      reviewed={reviewed.has(f.path)}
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
      <p className="px-4 pb-1 text-[11px] text-faint">
        {reviewed.size}/{review.files.length} reviewed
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

export function FilesPage({
  id,
  path,
  line,
  end,
  side = 'new',
}: {
  id: string;
  path?: string;
  line?: number;
  end?: number;
  side?: 'new' | 'old';
}) {
  const { data } = useReview(id);
  const navigate = useNavigate();
  const { diffMode, set, focus } = useUi(useShallow((s) => ({ diffMode: s.diffMode, set: s.set, focus: s.focus })));
  const mark = useReviewAction('progress', id);
  const ordered = useMemo(
    () => (data ? [...data.files.filter((f) => !f.skipped), ...data.files.filter((f) => f.skipped)] : []),
    [data],
  );
  const file = ordered.find((f) => f.path === path) ?? ordered[0];
  const select = (p: string) => void navigate({ to: '/r/$id/files', params: { id }, search: { path: p } });
  const reviewed = new Set(data?.progress.reviewedFiles ?? []);
  const lineFocus = useMemo(
    () => (line && file?.path === path ? { line, endLine: end, side } : undefined),
    [line, end, side, file?.path, path],
  );

  useEffect(() => {
    if (line && file) set({ anchor: `${file.path}:${line}` });
  }, [line, file, set]);

  useEffect(() => {
    const i = ordered.findIndex((f) => f.path === file?.path);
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
        () => file && mark.mutate(reviewed.has(file.path) ? { unreviewed: file.path } : { reviewed: file.path }),
      ),
      s: guard(() => set({ diffMode: useUi.getState().diffMode === 'split' ? 'unified' : 'split' })),
    });
  });

  if (!data) return null;
  if (!file) return <Empty title="No changed files" />;
  const isReviewed = reviewed.has(file.path);
  return (
    <div className="flex h-full">
      {!focus && (
        <aside className="w-72 shrink-0 border-r border-line bg-panel/40">
          <FileList review={data} selected={file.path} onSelect={select} />
        </aside>
      )}
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-bg/90 px-4 py-2 backdrop-blur">
          <code className="truncate font-mono text-[13px]">
            {file.oldPath && <span className="text-faint">{file.oldPath} → </span>}
            {file.path}
          </code>
          <Diffstat add={file.additions} del={file.deletions} />
          {file.skipped && (
            <span className="text-xs text-faint">
              ({file.skipped === 'review-md' ? 'skipped by REVIEW.md' : 'generated'})
            </span>
          )}
          <span className="ml-auto flex gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => set({ diffMode: diffMode === 'split' ? 'unified' : 'split' })}
            >
              {diffMode === 'split' ? <Rows2 size={13} /> : <Columns2 size={13} />}{' '}
              {diffMode === 'split' ? 'Unified' : 'Split'}
            </Button>
            <Button
              size="sm"
              variant={isReviewed ? 'outline' : 'primary'}
              onClick={() => mark.mutate(isReviewed ? { unreviewed: file.path } : { reviewed: file.path })}
            >
              <Check size={13} /> {isReviewed ? 'Reviewed' : 'Mark reviewed'}
            </Button>
          </span>
        </div>
        <div className="p-4">
          <div className="overflow-hidden rounded-xl border border-line bg-panel">
            <FileDiff file={file} comments={data.comments} reviewId={id} focus={lineFocus} />
          </div>
          <p className="mt-3 text-center text-xs text-faint">
            Click + beside a line to comment or ask; drag down the line numbers first for a range. n/p next/previous
            file · v reviewed · s split
          </p>
        </div>
      </div>
    </div>
  );
}
