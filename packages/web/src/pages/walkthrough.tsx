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
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { tinykeys } from 'tinykeys';
import { AiBanner } from '~/components/ai-banner';
import { Composer } from '~/components/comments';
import { Dialog } from '~/components/dialog';
import { FileDiff } from '~/components/file-diff';
import { Doc, lineOf } from '~/components/markdown';
import { Button, cx } from '~/components/ui';
import type { ReviewData } from '~/lib';
import { useReview, useReviewAction } from '~/queries';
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

function StopCard({
  stop,
  review,
  read,
  current,
}: {
  stop: Stop;
  review: ReviewData;
  read: boolean;
  current: boolean;
}) {
  const id = review.meta.id;
  const mark = useReviewAction('progress', id);
  const askAbout = useUi((s) => s.ask);
  const file = review.files.find((f) => f.path === stop.path);
  const side = file?.status === 'deleted' ? 'old' : 'new';
  const range = useMemo(() => ({ start: stop.start, end: stop.end, side }) as const, [stop.start, stop.end, side]);
  return (
    <div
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
          <Link to="/r/$id/files" params={{ id }} search={{ path: stop.path, line: stop.start }}>
            <Button size="sm" variant="ghost">
              <ExternalLink size={12} /> Files
            </Button>
          </Link>
        </span>
      </div>
      {stop.caption && <p className="border-b border-line px-3 py-2 text-muted">{stop.caption}</p>}
      {file ? (
        <FileDiff file={file} comments={review.comments} reviewId={id} range={range} mode="unified" />
      ) : (
        <p className="p-3 text-muted">File not in the diff.</p>
      )}
    </div>
  );
}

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

export function WalkthroughPage({ id }: { id: string }) {
  const { data } = useReview(id);
  const { wide, focus, set, ask } = useUi();
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const [overallOpen, setOverallOpen] = useState(false);
  const mark = useReviewAction('progress', id);
  const addComment = useReviewAction('comment add', id);
  const outline = data?.walkthrough.outline ?? [];
  const active = useActiveHeading(outline, scroller.current);
  const stops = data?.walkthrough.stops ?? [];
  const read = new Set(data?.progress.readStops ?? []);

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

  if (!data) return null;
  const overall = data.comments.find((c) => !c.path && c.author === 'me' && c.status !== 'pushed');
  const ids = new Map(outline.map((h) => [h.line, h.id]));
  const byLine = new Map(stops.map((s) => [s.line, s]));
  const heading = (Tag: 'h2' | 'h3' | 'h4') =>
    function H({ node, children }: { node?: unknown; children?: React.ReactNode }) {
      return <Tag id={ids.get(lineOf(node))}>{children}</Tag>;
    };

  return (
    <div className="flex h-full">
      {!focus && (
        <aside className="hidden w-64 shrink-0 border-r border-line lg:block">
          <Contents outline={outline} read={read} active={active} />
        </aside>
      )}
      <div ref={scroller} className="min-w-0 flex-1 overflow-y-auto">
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
          <Doc
            markdown={data.walkthrough.markdown}
            reviewId={id}
            className={wide ? '!max-w-none' : undefined}
            components={{
              h2: heading('h2'),
              h3: heading('h3'),
              h4: heading('h4'),
              pre: ({ node, children }) => {
                const stop = byLine.get(lineOf(node));
                if (!stop) return <pre>{children}</pre>;
                return (
                  <StopCard
                    stop={stop}
                    review={data}
                    read={read.has(stop.id)}
                    current={stops[current]?.id === stop.id}
                  />
                );
              },
            }}
          />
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
