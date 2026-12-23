import { Link, Outlet } from '@tanstack/react-router';
import { ArrowLeft, Bot, Moon, PanelRight, Sun } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { RightPanel } from '~/components/right-panel';
import { Avatar, Button, Chip, cx, Empty, Kbd, Tip } from '~/components/ui';
import { shortSha } from '~/lib';
import { useReview } from '~/queries';
import { useTheme, useUi } from '~/store';

const tab =
  'relative px-1 py-3 text-[13px] text-muted hover:text-fg data-[status=active]:text-fg data-[status=active]:after:absolute data-[status=active]:after:inset-x-0 data-[status=active]:after:-bottom-px data-[status=active]:after:h-0.5 data-[status=active]:after:bg-accent';

/** The right panel, resizable by dragging its left edge; the width is remembered. */
function SidePanel({
  review,
  hidden,
}: {
  review: NonNullable<ReturnType<typeof useReview>['data']>;
  /** Hidden, not unmounted, so closing the panel doesn't lose a running answer. */
  hidden: boolean;
}) {
  const width = useUi((s) => s.panelWidth);
  const set = useUi((s) => s.set);
  const drag = (e: React.PointerEvent) => {
    const startX = e.clientX;
    const startW = width;
    const move = (ev: PointerEvent) => set({ panelWidth: Math.min(760, Math.max(280, startW + startX - ev.clientX)) });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <aside style={{ width }} className={cx('relative shrink-0 border-l border-line', hidden && 'hidden')}>
      <div onPointerDown={drag} className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-accent/40" />
      <RightPanel review={review} />
    </aside>
  );
}

export function ReviewLayout({ id }: { id: string }) {
  const review = useReview(id);
  const { panelOpen, focus, set } = useUi(useShallow((s) => ({ panelOpen: s.panelOpen, focus: s.focus, set: s.set })));
  const { theme, toggle: toggleTheme } = useTheme();
  if (review.isLoading) return <p className="p-10 text-center text-muted">Loading review…</p>;
  if (!review.data) {
    return (
      <Empty title="Couldn't open this review">
        {review.error?.message}
        <p className="mt-3">
          <Link to="/" className="text-accent-fg underline">
            All reviews
          </Link>
        </p>
      </Empty>
    );
  }
  const { meta, walkthrough, progress, files } = review.data;
  const showPanel = panelOpen && !focus;
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-line bg-panel px-4">
        <Link to="/" aria-label="All reviews" className="text-muted hover:text-fg">
          <ArrowLeft size={16} />
        </Link>
        {meta.pr && <Avatar login={meta.pr.author} size={22} />}
        <div className="min-w-0 py-2">
          <p className="truncate text-sm font-semibold">
            {meta.title} {meta.pr && <span className="font-normal text-muted">#{meta.pr.number}</span>}
          </p>
          <p className="truncate font-mono text-[11px] text-faint">
            {meta.headRef} → {meta.baseRef} · {shortSha(meta.headSha)}
          </p>
        </div>
        {meta.aiAssisted.commits > 0 && (
          <Tip label="Commits with a Co-authored-by trailer from an AI assistant. Informational only.">
            <span>
              <Chip tone="accent">
                <Bot size={12} /> AI-assisted: {meta.aiAssisted.commits} of {meta.aiAssisted.total} commits
              </Chip>
            </span>
          </Tip>
        )}
        <nav className="ml-6 flex gap-5 self-stretch">
          <Link to="/r/$id/brief" params={{ id }} className={tab}>
            Brief
          </Link>
          <Link to="/r/$id/walkthrough" params={{ id }} className={tab}>
            Walkthrough{' '}
            <span className="text-faint">
              {progress.readStops.length}/{walkthrough.stops.length}
            </span>
          </Link>
          <Link to="/r/$id/files" params={{ id }} search={{}} className={tab}>
            Files{' '}
            <span className="text-faint">
              {progress.reviewedFiles.length}/{files.length}
            </span>
          </Link>
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => set({ commandOpen: true })}
            className="mr-2 hidden text-xs text-faint md:block"
          >
            <Kbd>⌘K</Kbd>
          </button>
          <Button variant="ghost" size="sm" aria-label="Theme" onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Side panel"
            onClick={() => set({ panelOpen: !panelOpen, focus: false })}
          >
            <PanelRight size={14} />
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-hidden">
          <Outlet />
        </main>
        {/* A panel per review: a question or answer must not show up under another one. */}
        <SidePanel key={id} review={review.data} hidden={!showPanel} />
      </div>
    </div>
  );
}
