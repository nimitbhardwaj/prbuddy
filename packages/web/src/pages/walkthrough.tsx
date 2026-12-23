import { Link } from '@tanstack/react-router';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Focus,
  MessageSquare,
  MessageSquarePlus,
  Square,
  StretchHorizontal,
} from 'lucide-react';
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import { useInView } from 'react-intersection-observer';
import type { Components } from 'react-markdown';
import { toast } from 'sonner';
import { tinykeys } from 'tinykeys';
import { useShallow } from 'zustand/react/shallow';
import { AiBanner } from '~/components/ai-banner';
import { Composer } from '~/components/comments';
import { Dialog } from '~/components/dialog';
import { FileDiff } from '~/components/file-diff';
import { Doc, lineOf } from '~/components/markdown';
import { Button, cx } from '~/components/ui';
import type { Comment, ReviewData, ReviewFile } from '~/lib';
import { NO_COMMENTS, useCommentsByFile, useReview, useReviewAction } from '~/queries';
import { isTyping } from '~/router';
import { useUi } from '~/store';

type Outline = ReviewData['walkthrough']['outline'];
type Stop = ReviewData['walkthrough']['stops'][number];

/** Stops under each heading, including its sub-headings (for the `2/3` counts). */
function rolledUp(outline: Outline): Map<string, string[]> {
  const out = new Map<string, string[]>();
  outline.forEach((h, i) => {
    const stops = [...h.stops];
    for (const sub of outline.slice(i + 1)) {
      if (sub.depth <= h.depth) break;
      stops.push(...sub.stops);
    }
    out.set(h.id, stops);
  });
  return out;
}

function Contents({ outline, read, active }: { outline: Outline; read: Set<string>; active: string | null }) {
  const counts = useMemo(() => rolledUp(outline), [outline]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  let hideBelow = Number.POSITIVE_INFINITY;
  return (
    <nav className="h-full overflow-y-auto px-3 py-6 text-[13px]">
      <p className="mb-2 px-2 text-[11px] font-medium uppercase tracking-wide text-faint">Contents</p>
      {outline.map((h, i) => {
        if (h.depth > hideBelow) return null;
        hideBelow = closed.has(h.id) ? h.depth : Number.POSITIVE_INFINITY;
        const stops = counts.get(h.id) ?? [];
        const done = stops.filter((s) => read.has(s)).length;
        const hasKids = (outline[i + 1]?.depth ?? 0) > h.depth;
        return (
          <div key={h.id} className="flex items-center" style={{ paddingLeft: (h.depth - 2) * 14 }}>
            <button
              type="button"
              aria-label="Toggle"
              onClick={() => setClosed((c) => new Set(c.has(h.id) ? [...c].filter((x) => x !== h.id) : [...c, h.id]))}
              className={cx('w-4 shrink-0 text-faint', !hasKids && 'invisible')}
            >
              {closed.has(h.id) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
            <a
              href={`#${h.id}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(h.id)?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={cx(
                'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1',
                active === h.id ? 'bg-raised text-fg' : 'text-muted hover:text-fg',
              )}
            >
              <span className="truncate">{h.text}</span>
              {stops.length > 0 && (
                <span
                  className={cx(
                    'ml-auto shrink-0 font-mono text-[11px]',
                    done === stops.length ? 'text-add' : 'text-faint',
                  )}
                >
                  {done === stops.length ? <Check size={12} /> : `${done}/${stops.length}`}
                </span>
              )}
            </a>
          </div>
        );
      })}
    </nav>
  );
}

interface StopProps {
  stop: Stop;
  file?: ReviewFile;
  comments: Comment[];
  reviewId: string;
  read: boolean;
  current: boolean;
  /** The scrolling element: diffs load as they come within 800px of it. */
  root: HTMLElement | null;
}

/** One `show` stop. Memoised: it re-renders only when its own props change, not on every page update. */
const StopCard = memo(function StopCard({ stop, file, comments, reviewId, read, current, root }: StopProps) {
  const mark = useReviewAction('progress', reviewId);
  const askAbout = useUi((s) => s.ask);
  const side = file?.status === 'deleted' ? 'old' : 'new';
  const range = useMemo(() => ({ start: stop.start, end: stop.end, side }) as const, [stop.start, stop.end, side]);
  // Parsing and highlighting a diff is the expensive part: only do it for stops near the viewport.
  const { ref, inView } = useInView({ root, rootMargin: '800px 0px', triggerOnce: true });
  return (
    <div
      ref={ref}
      id={`stop-${stop.id}`}
      data-stop={stop.id}
      className={cx(
        'not-prose my-6 overflow-hidden rounded-xl border bg-panel font-sans text-[13px] leading-normal transition-colors',
        current ? 'border-accent/60' : 'border-line',
      )}
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <button
          type="button"
          aria-label="Mark read"
          onClick={() => mark.mutate(read ? { unread: stop.id } : { read: stop.id })}
          className={read ? 'text-add' : 'text-faint hover:text-fg'}
        >
          {read ? <Check size={15} /> : <Square size={15} />}
        </button>
        <code className="truncate font-mono text-xs">
          {stop.path}
          <span className="text-faint">
            :{stop.start}
            {stop.end !== stop.start ? `-${stop.end}` : ''}
          </span>
        </code>
        <span className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => askAbout(`${stop.path}:${stop.start}-${stop.end}`)}>
            <MessageSquarePlus size={12} /> Ask
          </Button>
          <Link to="/r/$id/files" params={{ id: reviewId }} search={{ path: stop.path, line: stop.start }}>
            <Button size="sm" variant="ghost">
              <ExternalLink size={12} /> Files
            </Button>
          </Link>
        </span>
      </div>
      {stop.caption && <p className="border-b border-line px-3 py-2 text-muted">{stop.caption}</p>}
      {!file ? (
        <p className="p-3 text-muted">File not in the diff.</p>
      ) : inView ? (
        <FileDiff file={file} comments={comments} reviewId={reviewId} range={range} mode="unified" />
      ) : (
        // Roughly the diff's height (lines + 3 of context each side), so scrolling doesn't jump when it loads.
        <div style={{ height: (stop.end - stop.start + 7) * 20 }} />
      )}
    </div>
  );
});

function useActiveHeading(outline: Outline, root: HTMLElement | null): string | null {
  const [active, setActive] = useState<string | null>(outline[0]?.id ?? null);
  useEffect(() => {
    if (!root) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const top = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id);
      },
      { root, rootMargin: '0px 0px -70% 0px' },
    );
    for (const h of outline) {
      const el = document.getElementById(h.id);
      if (el) obs.observe(el);
    }
    return () => obs.disconnect();
  }, [outline, root]);
  return active;
}

/** What the Markdown overrides below need from the page. */
interface DocState {
  review: ReviewData;
  byFile: Map<string, Comment[]>;
  /** Source line of a heading → its outline id. */
  ids: Map<number, string>;
  /** Source line of a `show` fence → its stop. */
  byLine: Map<number, Stop>;
  read: Set<string>;
  currentId?: string;
  root: HTMLElement | null;
}

const DocContext = createContext<DocState | null>(null);

function useDocState(): DocState {
  const state = useContext(DocContext);
  if (!state) throw new Error('walkthrough Markdown rendered outside DocContext');
  return state;
}

function heading(Tag: 'h2' | 'h3' | 'h4') {
  return function H({ node, children }: { node?: unknown; children?: React.ReactNode }) {
    return <Tag id={useDocState().ids.get(lineOf(node))}>{children}</Tag>;
  };
}

/**
 * react-markdown overrides, defined once at module level: a component created during render is a new type
 * every render, and React would remount (re-parse, re-highlight) every stop each time.
 */
const components: Components = {
  h2: heading('h2'),
  h3: heading('h3'),
  h4: heading('h4'),
  pre: function Pre({ node, children }) {
    const { review, byFile, byLine, read, currentId, root } = useDocState();
    const stop = byLine.get(lineOf(node));
    if (!stop) return <pre>{children}</pre>;
    return (
      <StopCard
        stop={stop}
        file={review.files.find((f) => f.path === stop.path)}
        comments={byFile.get(stop.path) ?? NO_COMMENTS}
        reviewId={review.meta.id}
        read={read.has(stop.id)}
        current={currentId === stop.id}
        root={root}
      />
    );
  },
};

export function WalkthroughPage({ id }: { id: string }) {
  const { data } = useReview(id);
  const { wide, focus, set, ask } = useUi(
    useShallow((s) => ({ wide: s.wide, focus: s.focus, set: s.set, ask: s.ask })),
  );
  // State, not a ref: the observers need to re-run once the scroller exists.
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [current, setCurrent] = useState(0);
  const [overallOpen, setOverallOpen] = useState(false);
  const mark = useReviewAction('progress', id);
  const addComment = useReviewAction('comment add', id);
  const outline = data?.walkthrough.outline ?? [];
  const active = useActiveHeading(outline, root);
  const stops = data?.walkthrough.stops ?? [];
  const readStops = data?.progress.readStops;
  const read = useMemo(() => new Set(readStops ?? []), [readStops]);
  const ids = useMemo(() => new Map(outline.map((h) => [h.line, h.id])), [outline]);
  const byLine = useMemo(() => new Map(stops.map((s) => [s.line, s])), [stops]);
  const currentId = stops[current]?.id;
  const byFile = useCommentsByFile(data?.comments);
  const docState = useMemo(
    () => (data ? { review: data, byFile, ids, byLine, read, currentId, root } : null),
    [data, byFile, ids, byLine, read, currentId, root],
  );

  useEffect(() => {
    const go = (i: number) => {
      const next = Math.max(0, Math.min(stops.length - 1, i));
      setCurrent(next);
      document
        .querySelector(`[data-stop="${CSS.escape(stops[next]?.id ?? '')}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const guard = (fn: () => void) => (e: KeyboardEvent) => !isTyping(e) && fn();
    return tinykeys(window, {
      j: guard(() => go(current + 1)),
      k: guard(() => go(current - 1)),
      r: guard(() => {
        const s = stops[current];
        if (s) mark.mutate(read.has(s.id) ? { unread: s.id } : { read: s.id });
      }),
      a: guard(() => {
        const s = stops[current];
        if (s) ask(`${s.path}:${s.start}-${s.end}`);
      }),
      c: guard(() => setOverallOpen(true)),
      f: guard(() => set({ focus: !useUi.getState().focus })),
    });
  });

  if (!data || !docState) return null;
  const overall = data.comments.find((c) => !c.path && c.author === 'me' && c.status !== 'pushed');

  return (
    <div className="flex h-full">
      {!focus && (
        <aside className="hidden w-64 shrink-0 border-r border-line lg:block">
          <Contents outline={outline} read={read} active={active} />
        </aside>
      )}
      <div ref={setRoot} className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-bg/85 px-6 py-2 backdrop-blur">
          <Button size="sm" variant={wide ? 'outline' : 'ghost'} onClick={() => set({ wide: !wide })}>
            <StretchHorizontal size={13} /> Wide
          </Button>
          <Button size="sm" variant={focus ? 'outline' : 'ghost'} onClick={() => set({ focus: !focus })}>
            <Focus size={13} /> Focus
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOverallOpen(true)}>
            <MessageSquare size={13} /> Overall comment{overall ? ' ✓' : ''}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void navigator.clipboard.writeText(data.walkthrough.markdown).then(() => toast.success('Copied'))
            }
          >
            <Copy size={13} /> Copy as Markdown
          </Button>
          <span className="ml-auto text-xs text-faint">
            {read.size}/{stops.length} stops read
          </span>
        </div>
        <div className={cx('mx-auto px-8 py-8', wide ? 'max-w-[1200px] [&_.prose-doc]:max-w-none' : 'max-w-[86ch]')}>
          <AiBanner />
          <DocContext.Provider value={docState}>
            <Doc
              markdown={data.walkthrough.markdown}
              reviewId={id}
              className={wide ? '!max-w-none' : undefined}
              components={components}
            />
          </DocContext.Provider>
        </div>
      </div>
      <Dialog open={overallOpen} onOpenChange={setOverallOpen} title="Overall comment">
        <p className="mb-2 text-sm text-muted">Your summary. On a PR it becomes the review's body on GitHub.</p>
        <Composer
          initial={overall?.body ?? ''}
          submitLabel="Save"
          onCancel={() => setOverallOpen(false)}
          onSubmit={(body) => addComment.mutate({ body }, { onSuccess: () => setOverallOpen(false) })}
        />
      </Dialog>
    </div>
  );
}
