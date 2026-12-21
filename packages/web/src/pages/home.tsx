import * as Tabs from '@radix-ui/react-tabs';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { GitBranch, GitPullRequest, Loader2, RefreshCw, Search, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ApiError, type Args, type Result, stream } from '~/api';
import { useConsent } from '~/components/agent-run';
import { ConsentDialog } from '~/components/consent-dialog';
import { Dialog } from '~/components/dialog';
import { Avatar, Button, Chip, Diffstat, Empty, Kbd } from '~/components/ui';
import { keys, useList } from '~/queries';
import { useUi } from '~/store';

type ListData = Result<'list'>;
type Saved = ListData['reviews'][number];

interface Row {
  id: string;
  title: string;
  sub: string;
  author?: string;
  headSha: string;
  add?: number;
  del?: number;
  draft?: boolean;
  target: Args<'generate'>;
  slash: string;
}

function ReviewState({ row, saved, onGenerate }: { row: Row; saved?: Saved; onGenerate: () => void }) {
  const progress = useUi((s) => s.generating[row.id]);
  if (progress !== undefined) {
    return (
      <span className="flex max-w-[260px] items-center gap-2 text-xs text-muted">
        <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
        <span className="truncate">{progress || 'Generating…'}</span>
      </span>
    );
  }
  if (!saved) {
    return (
      <Button size="sm" onClick={onGenerate}>
        <Sparkles size={13} /> Generate
      </Button>
    );
  }
  const moved = saved.headSha !== row.headSha;
  return (
    <span className="flex items-center gap-2">
      {moved ? (
        <Chip tone="warn">New commits since review</Chip>
      ) : (
        <Chip>
          Ready · {saved.read}/{saved.stops} read
        </Chip>
      )}
      {moved && (
        <Button size="sm" variant="ghost" onClick={onGenerate}>
          <RefreshCw size={13} /> Regenerate
        </Button>
      )}
      <Link to="/r/$id/brief" params={{ id: row.id }}>
        <Button size="sm" variant="primary">
          Open
        </Button>
      </Link>
    </span>
  );
}

function useGenerate() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const set = useUi((s) => s.set);
  const consent = useConsent();
  const [fallback, setFallback] = useState<Row | null>(null);
  const progress = (id: string, text?: string) => set({ generating: { ...useUi.getState().generating, [id]: text } });
  const start = async (row: Row) => {
    progress(row.id, '');
    try {
      const r = await consent.run((yes) =>
        stream('generate', { ...row.target, yes }, (e) => {
          // Text says nothing about progress; no entry at all would mean "not running" and bring the button back.
          if (e.type !== 'text') progress(row.id, e.type === 'tool' ? `${e.name} ${e.detail}` : e.text);
        }),
      );
      if (r.saved)
        toast.success(`Review ready: ${row.title}`, {
          action: { label: 'Open', onClick: () => void navigate({ to: '/r/$id/brief', params: { id: r.id } }) },
        });
      else toast.error('The agent finished without saving a review.', { description: r.text.slice(0, 300) });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'cancelled') return;
      setFallback(row);
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      progress(row.id, undefined);
      const g = { ...useUi.getState().generating };
      delete g[row.id];
      set({ generating: g });
      await qc.invalidateQueries({ queryKey: keys.list });
    }
  };
  return { start, consent, fallback, setFallback };
}

function RowItem({ row, saved, onGenerate }: { row: Row; saved?: Saved; onGenerate: () => void }) {
  return (
    <li className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-raised/40">
      {row.author ? <Avatar login={row.author} size={28} /> : <GitBranch size={18} className="mx-1 text-faint" />}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {row.title} {row.draft && <Chip className="ml-1">draft</Chip>}
        </p>
        <p className="truncate text-xs text-muted">{row.sub}</p>
      </div>
      {row.add !== undefined && <Diffstat add={row.add} del={row.del ?? 0} />}
      <ReviewState row={row} saved={saved} onGenerate={onGenerate} />
    </li>
  );
}

function toRows(data: ListData) {
  const pr = (p: ListData['openPrs'][number]): Row => ({
    id: p.id,
    title: p.title,
    sub: `#${p.number} · ${p.author} · ${p.headRef} → ${p.baseRef}`,
    author: p.author,
    headSha: p.headSha,
    add: p.additions,
    del: p.deletions,
    draft: p.isDraft,
    target: { pr: String(p.number) },
    slash: `/prbuddy pr ${p.number}`,
  });
  return {
    requested: data.requested.map(pr),
    open: data.openPrs.map(pr),
    branches: data.branches.map(
      (b): Row => ({
        id: b.id,
        title: b.name,
        sub: b.untrustedSubject,
        headSha: b.headSha,
        target: { branch: b.name },
        slash: `/prbuddy branch ${b.name}`,
      }),
    ),
  };
}

export function HomePage() {
  const list = useList();
  const [query, setQuery] = useState('');
  const gen = useGenerate();
  const rows = useMemo(() => (list.data ? toRows(list.data) : null), [list.data]);
  // Until you pick a tab: the first one with something in it, once the list has loaded.
  const [tab, setTab] = useState<string>();
  const firstTab = !rows || rows.requested.length > 0 ? 'requested' : rows.open.length > 0 ? 'open' : 'branches';
  const saved = new Map((list.data?.reviews ?? []).map((r) => [r.id, r]));
  const filter = (rs: Row[]) => rs.filter((r) => `${r.title} ${r.sub}`.toLowerCase().includes(query.toLowerCase()));
  const tabs = [
    { key: 'requested', label: 'Requested from you', icon: <GitPullRequest size={14} />, rows: rows?.requested ?? [] },
    { key: 'open', label: 'Open PRs', icon: <GitPullRequest size={14} />, rows: rows?.open ?? [] },
    { key: 'branches', label: 'Local branches', icon: <GitBranch size={14} />, rows: rows?.branches ?? [] },
  ];
  const ghHint = list.data?.ghError && (
    <p>
      Pull requests need the GitHub CLI: run <code className="font-mono">gh auth login</code>. Branches still work.
    </p>
  );
  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <header className="mb-8 flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Reviews</h1>
          <p className="mt-1 text-sm text-muted">
            Pick a pull request or branch. Your agent writes the brief and walkthrough; you decide.
          </p>
        </div>
        <span className="text-xs text-faint">
          <Kbd>⌘K</Kbd> jump · <Kbd>?</Kbd> keys
        </span>
      </header>
      <Tabs.Root value={tab ?? firstTab} onValueChange={setTab}>
        <div className="mb-3 flex items-center gap-3">
          <Tabs.List className="flex gap-1 rounded-lg border border-line bg-panel p-1">
            {tabs.map((t) => (
              <Tabs.Trigger
                key={t.key}
                value={t.key}
                className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] text-muted data-[state=active]:bg-raised data-[state=active]:text-fg"
              >
                {t.icon} {t.label} <span className="text-faint">{t.rows.length}</span>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <label className="ml-auto flex h-9 w-64 items-center gap-2 rounded-lg border border-line bg-panel px-3 text-muted focus-within:border-accent/60">
            <Search size={14} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              className="w-full bg-transparent text-[13px] text-fg outline-none"
            />
          </label>
        </div>
        {list.isLoading && <p className="p-8 text-center text-muted">Loading…</p>}
        {list.error && <Empty title="Couldn't load">{list.error.message}</Empty>}
        {tabs.map((t) => (
          <Tabs.Content key={t.key} value={t.key}>
            {filter(t.rows).length === 0 ? (
              <Empty title="Nothing here">
                {t.key !== 'branches' && ghHint}
                <p className="mt-2">
                  No review yet? Install the skill with <code className="font-mono">prbuddy skill install</code>, then
                  run <code className="font-mono">/prbuddy</code> in Claude Code.
                </p>
              </Empty>
            ) : (
              <ul className="overflow-hidden rounded-xl border border-line bg-panel">
                {filter(t.rows).map((r) => (
                  <RowItem key={r.id} row={r} saved={saved.get(r.id)} onGenerate={() => void gen.start(r)} />
                ))}
              </ul>
            )}
          </Tabs.Content>
        ))}
      </Tabs.Root>
      <ConsentDialog open={gen.consent.asking} answer={gen.consent.answer} />
      <Dialog
        open={gen.fallback !== null}
        onOpenChange={(o) => !o && gen.setFallback(null)}
        title="Generate in your agent instead"
      >
        <p className="text-sm text-muted">
          prbuddy couldn't run your agent from here. Run this in Claude Code, in this repo:
        </p>
        <pre className="mt-3 rounded-lg border border-line bg-raised p-3 font-mono text-[13px]">
          {gen.fallback?.slash}
        </pre>
        <p className="mt-3 text-xs text-faint">
          Or set <code className="font-mono">agent</code> in <code className="font-mono">.prbuddy/config.json</code>{' '}
          (claude, claude-cli or acp).
        </p>
      </Dialog>
    </div>
  );
}
