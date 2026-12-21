import * as RTooltip from '@radix-ui/react-tooltip';
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  redirect,
} from '@tanstack/react-router';
import { useEffect } from 'react';
import { Toaster } from 'sonner';
import { tinykeys } from 'tinykeys';
import { z } from 'zod';
import { CommandMenu, HelpDialog } from '~/components/command-menu';
import { BriefPage } from '~/pages/brief';
import { FilesPage } from '~/pages/files';
import { HomePage } from '~/pages/home';
import { ReviewLayout } from '~/pages/review-layout';
import { WalkthroughPage } from '~/pages/walkthrough';
import { useTheme, useUi } from '~/store';

function Root() {
  const { theme } = useTheme();
  const set = useUi((s) => s.set);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);
  useEffect(
    () =>
      tinykeys(window, {
        '$mod+k': (e) => {
          e.preventDefault();
          set({ commandOpen: !useUi.getState().commandOpen });
        },
        'Shift+?': (e) => {
          if (isTyping(e)) return;
          set({ helpOpen: true });
        },
      }),
    [set],
  );
  return (
    <RTooltip.Provider>
      <Outlet />
      <CommandMenu />
      <HelpDialog />
      <Toaster theme={theme} position="bottom-right" richColors closeButton />
    </RTooltip.Provider>
  );
}

/** Single-key shortcuts must not fire while typing in a field. */
export function isTyping(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
}

const rootRoute = createRootRoute({ component: Root });

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage });

const reviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/r/$id',
  component: function Review() {
    return <ReviewLayout id={reviewRoute.useParams().id} />;
  },
});

const reviewIndexRoute = createRoute({
  getParentRoute: () => reviewRoute,
  path: '/',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/r/$id/brief', params });
  },
});

const briefRoute = createRoute({
  getParentRoute: () => reviewRoute,
  path: 'brief',
  component: function Brief() {
    return <BriefPage id={briefRoute.useParams().id} />;
  },
});

const walkthroughRoute = createRoute({
  getParentRoute: () => reviewRoute,
  path: 'walkthrough',
  component: function Walkthrough() {
    return <WalkthroughPage id={walkthroughRoute.useParams().id} />;
  },
});

const filesSearch = z.object({
  path: z.string().optional(),
  line: z.coerce.number().optional(),
  end: z.coerce.number().optional(),
  side: z.enum(['new', 'old']).optional(),
  /** Only the files changed since the last review. */
  since: z.boolean().optional(),
});

const filesRoute = createRoute({
  getParentRoute: () => reviewRoute,
  path: 'files',
  validateSearch: filesSearch,
  component: function Files() {
    const { id } = filesRoute.useParams();
    const search = filesRoute.useSearch();
    return (
      <FilesPage
        id={id}
        path={search.path}
        line={search.line}
        end={search.end}
        side={search.side}
        since={search.since}
      />
    );
  },
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  reviewRoute.addChildren([reviewIndexRoute, briefRoute, walkthroughRoute, filesRoute]),
]);

/** Hash history by default: the server only serves `/`, and reloads keep their place. Tests pass memory history. */
export function createAppRouter(history: RouterHistory = createHashHistory()) {
  return createRouter({ routeTree, history, defaultPreload: 'intent' });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
