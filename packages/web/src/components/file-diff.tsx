import { DiffModeEnum, DiffView, SplitSide } from '@git-diff-view/react';
import { MessageSquarePlus } from 'lucide-react';
import { useMemo } from 'react';
import { Composer, Thread } from '~/components/comments';
import { Button } from '~/components/ui';
import { type Comment, langOf, patchOf, type ReviewFile, threadsByLine } from '~/lib';
import { useReviewAction } from '~/queries';
import { useUi } from '~/store';

interface Props {
  file: ReviewFile;
  comments: Comment[];
  reviewId: string;
  /** Show only the lines near this range (walkthrough stops). */
  range?: { start: number; end: number; side: 'new' | 'old' };
  mode?: 'unified' | 'split';
}

/** One file's diff (or an excerpt of it) with inline comment threads and a composer on any diff line. */
export function FileDiff({ file, comments, reviewId, range, mode }: Props) {
  const theme = useUi((s) => s.theme);
  const globalMode = useUi((s) => s.diffMode);
  const askAbout = useUi((s) => s.ask);
  const add = useReviewAction('comment add', reviewId);
  const patch = useMemo(() => patchOf(file, range), [file, range]);
  const threads = useMemo(() => threadsByLine(comments, file.path), [comments, file.path]);
  const extendData = useMemo(() => {
    const out: { oldFile: Record<string, { data: Comment[] }>; newFile: Record<string, { data: Comment[] }> } = {
      oldFile: {},
      newFile: {},
    };
    for (const [key, list] of threads) {
      const [side, line] = key.split(':');
      out[side === 'old' ? 'oldFile' : 'newFile'][line ?? ''] = { data: list };
    }
    return out;
  }, [threads]);

  if (file.binary) return <p className="p-4 text-sm text-muted">Binary file: not shown.</p>;
  const lang = langOf(file.path);
  return (
    <DiffView<Comment[]>
      key={`${file.path}:${patch.length}:${theme}`}
      data={{
        oldFile: { fileName: file.oldPath ?? file.path, fileLang: lang },
        newFile: { fileName: file.path, fileLang: lang },
        hunks: [patch],
      }}
      diffViewMode={(mode ?? globalMode) === 'split' ? DiffModeEnum.Split : DiffModeEnum.Unified}
      diffViewTheme={theme}
      diffViewHighlight
      diffViewWrap
      diffViewAddWidget
      extendData={extendData}
      renderExtendLine={({ data }) => (
        <div className="px-3">
          {data.map((c) => (
            <Thread key={c.id} root={c} all={comments} reviewId={reviewId} />
          ))}
        </div>
      )}
      renderWidgetLine={({ side, lineNumber, onClose }) => {
        const s = side === SplitSide.old ? 'old' : 'new';
        return (
          <div className="space-y-2 px-3 py-2">
            <Composer
              onCancel={onClose}
              onSubmit={(body) =>
                add.mutate({ body, path: file.path, line: lineNumber, side: s }, { onSuccess: onClose })
              }
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                askAbout(`${file.path}:${lineNumber}`);
                onClose();
              }}
            >
              <MessageSquarePlus size={12} /> Ask about {file.path.split('/').pop()}:{lineNumber}
            </Button>
          </div>
        );
      }}
    />
  );
}
