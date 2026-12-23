import { Link } from '@tanstack/react-router';
import { type ComponentProps, memo, type ReactNode, useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { parseRef } from '~/lib';

/** An inline `path:line` ref: a link into Files. */
function RefCode({ reviewId, children }: { reviewId: string; children?: ReactNode }) {
  const text = String(children ?? '');
  const ref = parseRef(text);
  if (!ref) return <code>{children}</code>;
  return (
    <Link
      to="/r/$id/files"
      params={{ id: reviewId }}
      search={{ path: ref.path, line: ref.line }}
      className="!no-underline"
    >
      <code className="!text-accent-fg hover:!border-accent/60">{text}</code>
    </Link>
  );
}

type Props = { markdown: string; reviewId: string; components?: Components } & Omit<ComponentProps<'div'>, 'children'>;

const remarkPlugins = [remarkGfm];

/**
 * Brief and walkthrough Markdown. Refs become links; callers can replace blocks (e.g. `show` stops).
 * Memoised, and the overrides keep their identity: re-parsing a long walkthrough, or swapping component types
 * (which remounts everything under them), only happens when `markdown`, `reviewId` or `components` change.
 * Pass `components` as a module-level constant.
 */
export const Doc = memo(function Doc({ markdown, reviewId, components, className, ...rest }: Props) {
  const all = useMemo<Components>(
    () => ({
      code: ({ children, className: cls }) =>
        cls ? <code className={cls}>{children}</code> : <RefCode reviewId={reviewId}>{children}</RefCode>,
      a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      ),
      ...components,
    }),
    [reviewId, components],
  );
  return (
    <div className={`prose-doc ${className ?? ''}`} {...rest}>
      <Markdown remarkPlugins={remarkPlugins} components={all}>
        {markdown}
      </Markdown>
    </div>
  );
});

/** Source line of a react-markdown node, to match headings and `show` blocks to the CLI's outline. */
export const lineOf = (node: unknown) =>
  (node as { position?: { start: { line: number } } } | undefined)?.position?.start.line ?? -1;
