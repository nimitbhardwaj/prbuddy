import { Link } from '@tanstack/react-router';
import type { ComponentProps, ReactNode } from 'react';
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

/** Brief and walkthrough Markdown. Refs become links; callers can replace blocks (e.g. `show` stops). */
export function Doc({ markdown, reviewId, components, className, ...rest }: Props) {
  return (
    <div className={`prose-doc ${className ?? ''}`} {...rest}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ children, className: cls }) =>
            cls ? <code className={cls}>{children}</code> : <RefCode reviewId={reviewId}>{children}</RefCode>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
          ...components,
        }}
      >
        {markdown}
      </Markdown>
    </div>
  );
}

/** Source line of a react-markdown node, to match headings and `show` blocks to the CLI's outline. */
export const lineOf = (node: unknown) =>
  (node as { position?: { start: { line: number } } } | undefined)?.position?.start.line ?? -1;
