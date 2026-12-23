import { Check, CornerDownRight, GitPullRequest, Pencil, Sparkles, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Avatar, Button, Chip, cx } from '~/components/ui';
import { type Comment, repliesTo } from '~/lib';
import { useReviewAction } from '~/queries';

export function Composer({
  placeholder = 'Leave a comment',
  initial = '',
  onSubmit,
  onCancel,
  submitLabel = 'Comment',
}: {
  placeholder?: string;
  initial?: string;
  onSubmit: (body: string) => void;
  onCancel?: () => void;
  submitLabel?: string;
}) {
  const [body, setBody] = useState(initial);
  const submit = () => body.trim() && onSubmit(body.trim());
  return (
    <div className="rounded-lg border border-line bg-panel p-2 font-sans">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: the composer opens because the user asked to write
        autoFocus
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
          if (e.key === 'Escape') onCancel?.();
        }}
        placeholder={placeholder}
        rows={3}
        className="w-full resize-y bg-transparent text-[13px] outline-none placeholder:text-faint"
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-[11px] text-faint">⌘↵ to save · Markdown</span>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={submit} disabled={!body.trim()}>
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

const md = (text: string) => (
  <div className="prose-doc !text-[13px] !leading-relaxed [&_p]:!my-1">
    <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
  </div>
);

function Badge({ c }: { c: Comment }) {
  if (c.source === 'github')
    return (
      <Chip>
        <GitPullRequest size={11} /> GitHub
      </Chip>
    );
  if (c.source === 'suggestion') {
    return (
      <Chip tone={c.suggestion?.kind === 'bug' ? 'del' : c.suggestion?.kind === 'risk' ? 'warn' : 'accent'}>
        <Sparkles size={11} /> {c.suggestion?.kind ?? 'suggestion'}
        {c.status === 'draft' ? ' · draft' : ''}
      </Chip>
    );
  }
  if (c.status === 'pushed') return <Chip tone="add">pushed</Chip>;
  return null;
}

function CommentItem({ c, reviewId }: { c: Comment; reviewId: string }) {
  const [editing, setEditing] = useState(false);
  const edit = useReviewAction('comment edit', reviewId);
  const keep = useReviewAction('comment keep', reviewId);
  const dismiss = useReviewAction('comment dismiss', reviewId);
  const rm = useReviewAction('comment rm', reviewId);
  const name = c.author === 'me' ? 'You' : c.author === 'claude' ? 'Suggested' : c.author;
  return (
    <div className={cx('group py-2', c.outdated && 'opacity-60')}>
      <div className="mb-1 flex items-center gap-2 text-xs">
        <Avatar login={c.author} size={18} />
        <span className="font-medium">{name}</span>
        <Badge c={c} />
        {c.outdated && <Chip tone="warn">outdated</Chip>}
        <span className="ml-auto flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          {c.source !== 'github' && c.status !== 'pushed' && (
            <Button size="sm" variant="ghost" aria-label="Edit" onClick={() => setEditing(true)}>
              <Pencil size={12} />
            </Button>
          )}
          {c.source === 'local' && c.status !== 'pushed' && (
            <Button size="sm" variant="ghost" aria-label="Delete" onClick={() => rm.mutate({ id: c.id })}>
              <Trash2 size={12} />
            </Button>
          )}
        </span>
      </div>
      {editing ? (
        <Composer
          initial={c.body}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={(body) => edit.mutate({ id: c.id, body }, { onSuccess: () => setEditing(false) })}
        />
      ) : (
        md(c.body)
      )}
      {c.fix !== undefined && !editing && (
        <div className="mt-2 overflow-hidden rounded-md border border-add/30">
          <p className="bg-add/10 px-2 py-1 text-[11px] text-muted">Suggested change</p>
          <pre className="overflow-x-auto px-2 py-1.5 font-mono text-xs">{c.fix || '(delete these lines)'}</pre>
        </div>
      )}
      {c.suggestion && (
        <p className="mt-1 text-xs text-muted">
          <span className="font-medium text-faint">Why · {c.suggestion.confidence} confidence: </span>
          {c.suggestion.why}
        </p>
      )}
      {c.source === 'suggestion' && c.status === 'draft' && !editing && (
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="primary" onClick={() => keep.mutate({ id: c.id })}>
            <Check size={12} /> Keep
          </Button>
          <Button size="sm" onClick={() => setEditing(true)}>
            <Pencil size={12} /> Edit
          </Button>
          <Button size="sm" variant="ghost" onClick={() => dismiss.mutate({ id: c.id })}>
            <X size={12} /> Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

/** A comment and its replies, with a reply box. */
export function Thread({ root, all, reviewId }: { root: Comment; all: Comment[]; reviewId: string }) {
  const [replying, setReplying] = useState(false);
  const reply = useReviewAction('comment reply', reviewId);
  return (
    <div className="my-2 rounded-lg border border-line bg-raised/60 px-3 font-sans">
      <CommentItem c={root} reviewId={reviewId} />
      {repliesTo(all, root.id).map((r) => (
        <div key={r.id} className="border-t border-line/70 pl-4">
          <CommentItem c={r} reviewId={reviewId} />
        </div>
      ))}
      <div className="border-t border-line/70 py-2">
        {replying ? (
          <Composer
            placeholder="Reply"
            submitLabel="Reply"
            onCancel={() => setReplying(false)}
            onSubmit={(body) => reply.mutate({ id: root.id, body }, { onSuccess: () => setReplying(false) })}
          />
        ) : (
          <button
            type="button"
            onClick={() => setReplying(true)}
            className="flex items-center gap-1 text-xs text-muted hover:text-fg"
          >
            <CornerDownRight size={12} /> Reply
          </button>
        )}
      </div>
    </div>
  );
}
