import {
  DiffModeEnum,
  DiffViewWithMultiSelect,
  type DiffViewWithMultiSelectRef,
  SplitSide,
} from '@git-diff-view/react';
import { MessageSquarePlus } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { Composer, Thread } from '~/components/comments';
import { Button } from '~/components/ui';
import { type Comment, langOf, patchOf, type ReviewFile, scopeToHunk, threadsByLine } from '~/lib';
import { useReviewAction } from '~/queries';
import { useTheme, useUi } from '~/store';

export interface LineFocus {
  line: number;
  endLine?: number;
  side: 'new' | 'old';
}

interface Props {
  file: ReviewFile;
  comments: Comment[];
  reviewId: string;
  /** Show only the lines near this range (walkthrough stops). */
  range?: { start: number; end: number; side: 'new' | 'old' };
  mode?: 'unified' | 'split';
  /** Scroll to these lines and highlight them (e.g. a comment picked in the Comments list). */
  focus?: LineFocus;
}

/** The row of a line, in unified or split mode (attributes from @git-diff-view/react). */
const rowSelector = ({ line, side }: LineFocus) =>
  `[data-line-${side}-num="${line}"], [data-side="${side}"] [data-line-num="${line}"]`;

/** Calls `fn` with the first element matching `selector` once the diff has rendered it. */
function whenRendered(root: HTMLElement, selector: string, fn: (el: Element) => void): () => void {
  const found = root.querySelector(selector);
  if (found) {
    fn(found);
    return () => {};
  }
  const obs = new MutationObserver(() => {
    const el = root.querySelector(selector);
    if (!el) return;
    obs.disconnect();
    fn(el);
  });
  obs.observe(root, { childList: true, subtree: true });
  return () => obs.disconnect();
}

/**
 * One file's diff (or an excerpt of it) with inline comment threads. Click + beside a line to comment on it,
 * or drag down the line numbers first to comment on a range.
 */
export function FileDiff({ file, comments, reviewId, range, mode, focus }: Props) {
  const { theme } = useTheme();
  const globalMode = useUi((s) => s.diffMode);
  const askAbout = useUi((s) => s.ask);
  const add = useReviewAction('comment add', reviewId);
  const view = useRef<DiffViewWithMultiSelectRef>(null);
  const box = useRef<HTMLDivElement>(null);
  const patch = useMemo(() => patchOf(file, range), [file, range]);
  // DiffView rebuilds (parse + syntax highlight) whenever `data` changes identity: keep it stable.
  const data = useMemo(() => {
    const lang = langOf(file.path);
    return {
      oldFile: { fileName: file.oldPath ?? file.path, fileLang: lang },
      newFile: { fileName: file.path, fileLang: lang },
      hunks: [patch],
    };
  }, [file.path, file.oldPath, patch]);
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

  const focusKey = focus && `${focus.side}:${focus.line}:${focus.endLine ?? focus.line}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey is focus by value
  useEffect(() => {
    const root = box.current;
    if (!focus || !root) return;
    const end = focus.endLine ?? focus.line;
    view.current?.setPreselectedLines({ old: [], new: [], [focus.side]: [focus.line, end] });
    return whenRendered(root, rowSelector(focus), (el) => el.scrollIntoView({ block: 'center' }));
  }, [focusKey, patch]);

  if (file.binary) return <p className="p-4 text-sm text-muted">Binary file: not shown.</p>;
  return (
    <div ref={box}>
      <DiffViewWithMultiSelect<Comment[]>
        ref={view}
        key={`${file.path}:${patch.length}:${theme}`}
        data={data}
        diffViewMode={(mode ?? globalMode) === 'split' ? DiffModeEnum.Split : DiffModeEnum.Unified}
        diffViewTheme={theme}
        diffViewHighlight
        diffViewWrap
        diffViewAddWidget
        extendData={extendData}
        scopeMultiSelectToHunk={(r) => scopeToHunk(file, r)}
        renderExtendLine={({ data: list }) => (
          <div className="px-3">
            {list.map((c) => (
              <Thread key={c.id} root={c} all={comments} reviewId={reviewId} />
            ))}
          </div>
        )}
        renderWidgetLine={({ side, fromLineNumber, lineNumber, onClose }) => {
          const s = side === SplitSide.old ? 'old' : 'new';
          const multi = fromLineNumber !== lineNumber;
          const ref = multi ? `${fromLineNumber}-${lineNumber}` : `${lineNumber}`;
          return (
            <div className="space-y-2 px-3 py-2">
              {multi && <p className="font-sans text-xs text-muted">Lines {ref}</p>}
              <Composer
                onCancel={onClose}
                onSubmit={(body) =>
                  add.mutate(
                    { body, path: file.path, line: fromLineNumber, ...(multi ? { endLine: lineNumber } : {}), side: s },
                    { onSuccess: onClose },
                  )
                }
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  askAbout(`${file.path}:${ref}`);
                  onClose();
                }}
              >
                <MessageSquarePlus size={12} /> Ask about {file.path.split('/').pop()}:{ref}
              </Button>
            </div>
          );
        }}
      />
    </div>
  );
}
