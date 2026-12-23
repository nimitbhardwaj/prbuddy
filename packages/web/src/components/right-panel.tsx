import * as Tabs from '@radix-ui/react-tabs';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { GitPullRequest, Loader2, MapPin, MessageSquare, Plus, Send, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import { ApiError, call, type Result, stream } from '~/api';
import { useConsent } from '~/components/agent-run';
import { ConsentDialog } from '~/components/consent-dialog';
import { Dialog } from '~/components/dialog';
import { Doc } from '~/components/markdown';
import { Avatar, Button, Chip, cx } from '~/components/ui';
import type { Comment, ReviewData } from '~/lib';
import { keys } from '~/queries';
import { useUi } from '~/store';

function AskTab({ review }: { review: ReviewData }) {
  const id = review.meta.id;
  const { anchor, threads, shown, set } = useUi(
    useShallow((s) => ({
      anchor: s.anchor,
      threads: s.threads,
      shown: s.panelOpen && !s.focus && s.panelTab === 'ask',
      set: s.set,
    })),
  );
  const threadId = threads[id];
  const thread = review.threads.find((t) => t.id === threadId);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<{ q: string; a: string; tool?: string } | null>(null);
  const consent = useConsent();
  const qc = useQueryClient();
  const end = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the conversation grows or comes back into view
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, and React would call it as a cleanup.
    end.current?.scrollIntoView({ block: 'end' });
  }, [pending?.a, thread?.messages.length, shown]);

  const send = async () => {
    const q = question.trim();
    if (!q || pending) return;
    setQuestion('');
    setPending({ q, a: '' });
    try {
      const r = await consent.run((yes) =>
        stream('ask', { review: id, question: q, thread: threadId, anchor: anchor ?? undefined, yes }, (e) =>
          setPending(
            (p) =>
              p &&
              (e.type === 'text'
                ? { ...p, a: p.a + e.text, tool: undefined }
                : { ...p, tool: e.type === 'tool' ? `${e.name} ${e.detail}` : e.text }),
          ),
        ),
      );
      set({ threads: { ...useUi.getState().threads, [id]: r.threadId } });
      await qc.invalidateQueries({ queryKey: keys.review(id) });
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'cancelled'))
        toast.error(err instanceof Error ? err.message : String(err));
      setQuestion(q);
    } finally {
      setPending(null);
    }
  };

  const messages = [
    ...(thread?.messages ?? []),
    ...(pending
      ? [
          { role: 'user' as const, text: pending.q, at: 'p' },
          { role: 'assistant' as const, text: pending.a, at: 'pa' },
        ]
      : []),
  ];
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <select
          value={threadId ?? ''}
          onChange={(e) => set({ threads: { ...threads, [id]: e.target.value || undefined } })}
          className="min-w-0 flex-1 truncate rounded-md border border-line bg-panel px-2 py-1 text-xs"
        >
          <option value="">New thread</option>
          {review.threads.map((t) => (
            <option key={t.id} value={t.id}>
              {t.messages[0]?.text.slice(0, 60) ?? t.id}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => set({ threads: { ...threads, [id]: undefined } })}
          aria-label="New thread"
        >
          <Plus size={13} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {messages.length === 0 && (
          <p className="mt-8 text-center text-sm text-muted">
            Ask your agent about this change. It sees the brief, the walkthrough and the diff, and can read code at the
            reviewed commit. It can't edit anything.
          </p>
        )}
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.at} className="ml-8 rounded-lg bg-accent/15 px-3 py-2 text-[13px]">
              {m.text}
            </div>
          ) : (
            <div key={m.at} className="text-[13px]">
              {m.text ? (
                <Doc markdown={m.text} reviewId={id} className="!text-[13px] !leading-relaxed" />
              ) : (
                <Loader2 size={14} className="animate-spin text-accent" />
              )}
            </div>
          ),
        )}
        {pending?.tool && <p className="truncate font-mono text-[11px] text-faint">· {pending.tool}</p>}
        <div ref={end} />
      </div>
      <div className="border-t border-line p-3">
        {anchor && (
          <p className="mb-2 flex items-center gap-1 text-xs text-muted">
            <MapPin size={12} /> about <code className="font-mono text-accent-fg">{anchor}</code>
            <button
              type="button"
              aria-label="Clear"
              onClick={() => set({ anchor: null })}
              className="ml-auto text-faint hover:text-fg"
            >
              <X size={12} />
            </button>
          </p>
        )}
        <div className="flex items-end gap-2 rounded-lg border border-line bg-panel p-2 focus-within:border-accent/60">
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="Ask about this change…"
            className="flex-1 resize-none bg-transparent text-[13px] outline-none placeholder:text-faint"
          />
          <Button
            size="sm"
            variant="primary"
            onClick={() => void send()}
            disabled={!question.trim() || !!pending}
            aria-label="Send"
          >
            {pending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
          </Button>
        </div>
      </div>
      <ConsentDialog open={consent.asking} answer={consent.answer} />
    </div>
  );
}

type Filter = 'all' | 'draft' | 'kept' | 'github';

function PushDialog({
  review,
  open,
  onOpenChange,
}: {
  review: ReviewData;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const id = review.meta.id;
  const [preview, setPreview] = useState<Result<'gh push'> | Result<'export'> | null>(null);
  const [submit, setSubmit] = useState(false);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const isPr = !!review.meta.pr;
  useEffect(() => {
    if (!open) return;
    setPreview(null);
    (isPr ? call('gh push', { review: id, dryRun: true }) : call('export', { review: id })).then(
      setPreview,
      (e: Error) => toast.error(e.message),
    );
  }, [open, id, isPr]);
  const push = async (force = false) => {
    setBusy(true);
    try {
      await call('gh push', { review: id, submit, force });
      toast.success(submit ? 'Review posted on GitHub' : 'Pending review created on GitHub: submit it there');
      onOpenChange(false);
      await qc.invalidateQueries({ queryKey: keys.review(id) });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'conflict' && window.confirm(`${err.message}\n\nPush anyway?`))
        return push(true);
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  if (!isPr) {
    const md = preview && 'markdown' in preview ? preview.markdown : '';
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title="Export comments">
        <p className="mb-2 text-sm text-muted">Paste this to the author, or into their agent.</p>
        <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-raised p-3 font-mono text-xs">
          {md || '…'}
        </pre>
        <div className="mt-3 flex justify-end">
          <Button
            variant="primary"
            onClick={() => void navigator.clipboard.writeText(md).then(() => toast.success('Copied'))}
          >
            Copy Markdown
          </Button>
        </div>
      </Dialog>
    );
  }
  const r = preview && 'review' in preview ? preview : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Push to GitHub">
      {!r ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-muted">
            This posts exactly what's below. It never approves or requests changes; do that on GitHub.
          </p>
          {r.outdated.length > 0 && (
            <p className="mt-2 text-xs text-warn">
              {r.outdated.length} kept comment(s) are outdated and stay here: their lines changed since you wrote them.
              Delete them, or comment again on the new lines.
            </p>
          )}
          <div className="mt-3 max-h-[45vh] space-y-2 overflow-auto">
            {r.review.body && (
              <div className="rounded-lg border border-line bg-raised p-2 text-xs">
                <b>Review body:</b> {r.review.body}
              </div>
            )}
            {r.review.comments.map((c) => (
              <div
                key={`${c.path}:${c.line}:${c.body.slice(0, 20)}`}
                className="rounded-lg border border-line bg-raised p-2 text-xs"
              >
                <code className="font-mono text-accent-fg">
                  {c.path}:{c.line}
                </code>{' '}
                {c.body}
              </div>
            ))}
            {r.replies.map((c) => (
              <div
                key={`${c.replyTo}:${c.body.slice(0, 20)}`}
                className="rounded-lg border border-line bg-raised p-2 text-xs"
              >
                Reply: {c.body}
              </div>
            ))}
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={submit} onChange={(e) => setSubmit(e.target.checked)} /> Submit now as
            Comment (otherwise left pending)
          </label>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || (r.review.comments.length === 0 && !r.review.body && r.replies.length === 0)}
              onClick={() => void push()}
            >
              <GitPullRequest size={13} /> Push {r.review.comments.length + r.replies.length} comment(s)
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function CommentsTab({ review }: { review: ReviewData }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [pushing, setPushing] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const id = review.meta.id;
  const match = (c: Comment) =>
    !c.replyTo &&
    c.status !== 'dismissed' &&
    (filter === 'all' ||
      (filter === 'github'
        ? c.source === 'github'
        : c.source !== 'github' && (filter === 'draft' ? c.status === 'draft' : c.status === 'kept')));
  const onWalkthrough = useRouterState({ select: (s) => s.location.pathname.endsWith('/walkthrough') });
  /** On the walkthrough, scroll to the stop that shows the comment (no page change); else open it in Files. */
  const openComment = (c: Comment) => {
    if (!c.path || !c.line) return;
    const line = c.line;
    const stop = review.walkthrough.stops.find((s) => s.path === c.path && s.start <= line && line <= s.end);
    const card = onWalkthrough && stop && document.querySelector(`[data-stop="${CSS.escape(stop.id)}"]`);
    if (card) return card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void navigate({
      to: '/r/$id/files',
      params: { id },
      search: { path: c.path, line, end: c.endLine, side: c.side },
    });
  };
  const shown = review.comments.filter(match);
  const groups = new Map<string, Comment[]>();
  for (const c of shown) groups.set(c.path ?? '', [...(groups.get(c.path ?? '') ?? []), c]);
  const pull = async () => {
    try {
      const r = await call('gh pull', { review: id });
      toast.success(`${r.added} new GitHub comments`);
      await qc.invalidateQueries({ queryKey: keys.review(id) });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2">
        {(['all', 'draft', 'kept', 'github'] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={cx(
              'rounded-md px-2 py-1 text-xs capitalize',
              filter === f ? 'bg-raised text-fg' : 'text-muted hover:text-fg',
            )}
          >
            {f === 'draft' ? 'Drafts' : f === 'github' ? 'GitHub' : f}
          </button>
        ))}
        <span className="ml-auto flex gap-1">
          {review.meta.pr && (
            <Button size="sm" variant="ghost" onClick={() => void pull()} aria-label="Refresh from GitHub">
              <GitPullRequest size={13} />
            </Button>
          )}
          <Button size="sm" variant="primary" onClick={() => setPushing(true)}>
            <Upload size={12} /> {review.meta.pr ? 'Push' : 'Export'}
          </Button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {shown.length === 0 && <p className="mt-8 text-center text-sm text-muted">No comments here yet.</p>}
        {[...groups].map(([path, list]) => (
          <div key={path} className="mb-4">
            <p className="mb-1 truncate font-mono text-[11px] text-faint">{path || 'Overall'}</p>
            {list.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => openComment(c)}
                className="mb-1 w-full rounded-lg border border-line bg-panel p-2 text-left hover:border-accent/40"
              >
                <span className="mb-1 flex items-center gap-1.5 text-[11px] text-muted">
                  <Avatar login={c.author} size={14} />{' '}
                  {c.author === 'me' ? 'You' : c.author === 'claude' ? 'Suggested' : c.author}
                  {c.line && <span className="font-mono">L{c.line}</span>}
                  {c.status === 'draft' && <Chip>draft</Chip>}
                  {c.status === 'pushed' && <Chip tone="add">pushed</Chip>}
                </span>
                <span className="line-clamp-3 text-xs">
                  <Markdown remarkPlugins={[remarkGfm]}>{c.body}</Markdown>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <PushDialog review={review} open={pushing} onOpenChange={setPushing} />
    </div>
  );
}

export function RightPanel({ review }: { review: ReviewData }) {
  const { panelTab, set } = useUi(useShallow((s) => ({ panelTab: s.panelTab, set: s.set })));
  const trig =
    'flex items-center gap-1.5 px-3 py-2.5 text-[13px] text-muted data-[state=active]:text-fg data-[state=active]:shadow-[inset_0_-2px_0_var(--color-accent)]';
  return (
    <Tabs.Root
      value={panelTab}
      onValueChange={(v) => set({ panelTab: v as 'ask' | 'comments' })}
      className="flex h-full flex-col bg-panel"
    >
      <Tabs.List className="flex border-b border-line">
        <Tabs.Trigger value="ask" className={trig}>
          <MessageSquare size={13} /> Ask
        </Tabs.Trigger>
        <Tabs.Trigger value="comments" className={trig}>
          Comments{' '}
          <span className="text-faint">
            {review.comments.filter((c) => c.status !== 'dismissed' && !c.replyTo).length}
          </span>
        </Tabs.Trigger>
      </Tabs.List>
      {/* Hidden, not unmounted: a running answer and an unsent question survive a look at Comments. */}
      <Tabs.Content value="ask" forceMount className="min-h-0 flex-1 data-[state=inactive]:hidden">
        <AskTab review={review} />
      </Tabs.Content>
      <Tabs.Content value="comments" className="min-h-0 flex-1">
        <CommentsTab review={review} />
      </Tabs.Content>
    </Tabs.Root>
  );
}
