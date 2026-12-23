import { Link } from '@tanstack/react-router';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  FileCode,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  SkipForward,
} from 'lucide-react';
import { AiBanner } from '~/components/ai-banner';
import { Doc } from '~/components/markdown';
import { Button, Chip, Diffstat, Tip } from '~/components/ui';
import { reviewTime, riskOf, shortSha } from '~/lib';
import { useReview } from '~/queries';

export function BriefPage({ id }: { id: string }) {
  const { data } = useReview(id);
  if (!data) return null;
  const { meta, files, comments, brief } = data;
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  const reviewedLines = files.filter((f) => !f.skipped).reduce((n, f) => n + f.additions + f.deletions, 0);
  const risk = riskOf(brief);
  const suggestions = comments.filter((c) => c.source === 'suggestion' && c.status !== 'dismissed').length;
  const skipped = Object.keys(meta.skipped).length;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[78ch] px-8 py-10">
        <div className="mb-6 flex flex-wrap gap-2">
          <Chip>
            <FileCode size={12} /> {files.length} files
          </Chip>
          <Chip>
            <Diffstat add={add} del={del} />
          </Chip>
          <Tip label="At about 300 changed lines an hour: in SmartBear's study at Cisco, reviewers caught the most defects below that pace, and fewer after an hour or so. Longer than that? Take a break between chapters.">
            <span>
              <Chip>
                <Clock size={12} /> ≈ {reviewTime(reviewedLines)} to review
              </Chip>
            </span>
          </Tip>
          {meta.since && meta.since.files.length > 0 && (
            <Link to="/r/$id/files" params={{ id }} search={{ since: true }}>
              <Chip tone="accent">
                <RefreshCw size={12} /> {meta.since.files.length} changed since {shortSha(meta.since.headSha)}
              </Chip>
            </Link>
          )}
          {risk && (
            <Chip tone={risk === 'high' ? 'del' : risk === 'medium' ? 'warn' : 'add'}>
              <ShieldAlert size={12} /> {risk} risk
            </Chip>
          )}
          <Chip tone="accent">
            <MessageSquare size={12} /> {suggestions} suggestions
          </Chip>
          {skipped > 0 && (
            <Chip>
              <SkipForward size={12} /> {skipped} skipped
            </Chip>
          )}
          {meta.rulesEdited && <Chip tone="warn">Edits REVIEW.md</Chip>}
          {meta.injection.length > 0 && (
            <Tip
              label={
                <span className="block max-w-xs">{meta.injection.map((h) => `${h.where}: ${h.text}`).join('\n')}</span>
              }
            >
              <span>
                <Chip tone="warn">
                  <AlertTriangle size={12} /> Possible AI-directed text ({meta.injection.length})
                </Chip>
              </span>
            </Tip>
          )}
        </div>
        <AiBanner />
        {meta.injection.length > 0 && (
          <div className="mb-6 rounded-lg border border-warn/30 bg-warn/5 p-3 text-xs">
            <p className="mb-1 font-medium text-warn">
              Text in this change looks aimed at an AI reviewer. Check these lines yourself:
            </p>
            <ul className="space-y-0.5 font-mono">
              {meta.injection.map((h) => {
                const [path, line] = h.where.split(':');
                return (
                  <li key={`${h.where}${h.text}`} className="truncate text-muted">
                    {line && path ? (
                      <Link
                        to="/r/$id/files"
                        params={{ id }}
                        search={{ path, line: Number(line) }}
                        className="text-accent-fg"
                      >
                        {h.where}
                      </Link>
                    ) : (
                      h.where
                    )}{' '}
                    {h.text}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <Doc markdown={brief} reviewId={id} />
        <div className="mt-10">
          <Link to="/r/$id/walkthrough" params={{ id }}>
            <Button variant="primary">
              Start walkthrough <ArrowRight size={14} />
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
