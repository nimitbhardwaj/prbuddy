import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Command } from 'cmdk';
import { BookOpen, FileCode, FileText, Home, Moon, PanelRight, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Dialog } from '~/components/dialog';
import { Kbd } from '~/components/ui';
import type { ReviewData } from '~/lib';
import { keys, useList } from '~/queries';
import { useTheme, useUi } from '~/store';

function Item({
  onSelect,
  icon,
  children,
  hint,
}: {
  onSelect: () => void;
  icon: ReactNode;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <Command.Item
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-muted data-[selected=true]:bg-raised data-[selected=true]:text-fg"
    >
      <span className="text-faint">{icon}</span>
      <span className="truncate">{children}</span>
      {hint && <span className="ml-auto font-mono text-[11px] text-faint">{hint}</span>}
    </Command.Item>
  );
}

const group =
  'px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-faint';

/** ⌘K: reviews, chapters, files and actions. */
export function CommandMenu() {
  const { commandOpen, set } = useUi(useShallow((s) => ({ commandOpen: s.commandOpen, set: s.set })));
  const { theme, toggle: toggleTheme } = useTheme();
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { id?: string };
  const qc = useQueryClient();
  const list = useList(commandOpen);
  const review = params.id ? qc.getQueryData<ReviewData>(keys.review(params.id)) : undefined;
  const go = (fn: () => void) => {
    set({ commandOpen: false });
    fn();
  };
  const id = params.id ?? '';
  return (
    <Command.Dialog
      open={commandOpen}
      onOpenChange={(o) => set({ commandOpen: o })}
      label="Command menu"
      className="fixed left-1/2 top-[12%] z-50 w-[min(620px,92vw)] -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-panel shadow-2xl"
      overlayClassName="fixed inset-0 z-40 bg-black/50"
    >
      <Command.Input
        placeholder="Jump to a review, chapter, file or action…"
        className="w-full border-b border-line bg-transparent px-4 py-3 text-sm outline-none placeholder:text-faint"
      />
      <Command.List className="max-h-[60vh] overflow-y-auto p-1">
        <Command.Empty className="p-4 text-center text-sm text-muted">Nothing found.</Command.Empty>
        {review && (
          <>
            <Command.Group heading="Chapters" className={group}>
              {review.walkthrough.outline.map((h) => (
                <Item
                  key={h.id}
                  icon={<BookOpen size={14} />}
                  onSelect={() => go(() => void navigate({ to: '/r/$id/walkthrough', params: { id }, hash: h.id }))}
                >
                  <span style={{ paddingLeft: (h.depth - 2) * 12 }}>{h.text}</span>
                </Item>
              ))}
            </Command.Group>
            <Command.Group heading="Files" className={group}>
              {review.files.map((f) => (
                <Item
                  key={f.path}
                  icon={<FileCode size={14} />}
                  onSelect={() =>
                    go(() => void navigate({ to: '/r/$id/files', params: { id }, search: { path: f.path } }))
                  }
                >
                  {f.path}
                </Item>
              ))}
            </Command.Group>
          </>
        )}
        <Command.Group heading="Reviews" className={group}>
          {(list.data?.reviews ?? []).map((r) => (
            <Item
              key={r.id}
              icon={<FileText size={14} />}
              hint={r.id}
              onSelect={() => go(() => void navigate({ to: '/r/$id/brief', params: { id: r.id } }))}
            >
              {r.title}
            </Item>
          ))}
        </Command.Group>
        <Command.Group heading="Actions" className={group}>
          <Item icon={<Home size={14} />} onSelect={() => go(() => void navigate({ to: '/' }))}>
            All reviews
          </Item>
          <Item icon={theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />} onSelect={() => go(toggleTheme)}>
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </Item>
          <Item
            icon={<PanelRight size={14} />}
            onSelect={() => go(() => set({ panelOpen: !useUi.getState().panelOpen }))}
          >
            Toggle side panel
          </Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}

const SHORTCUTS: [string, [string, string][]][] = [
  [
    'Everywhere',
    [
      ['⌘K', 'command menu'],
      ['?', 'this help'],
    ],
  ],
  [
    'Walkthrough',
    [
      ['j / k', 'next / previous stop'],
      ['r', 'mark stop read'],
      ['a', 'ask about the stop'],
      ['c', 'overall comment'],
      ['f', 'focus mode'],
    ],
  ],
  [
    'Files',
    [
      ['n / p', 'next / previous file'],
      ['v', 'mark file reviewed'],
      ['s', 'split / unified'],
    ],
  ],
];

export function HelpDialog() {
  const { helpOpen, set } = useUi(useShallow((s) => ({ helpOpen: s.helpOpen, set: s.set })));
  return (
    <Dialog open={helpOpen} onOpenChange={(o) => set({ helpOpen: o })} title="Keyboard shortcuts">
      <div className="grid gap-4 sm:grid-cols-3">
        {SHORTCUTS.map(([title, rows]) => (
          <div key={title}>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-faint">{title}</p>
            {rows.map(([k, label]) => (
              <p key={k} className="flex items-center justify-between gap-2 py-0.5 text-[13px] text-muted">
                {label} <Kbd>{k}</Kbd>
              </p>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
