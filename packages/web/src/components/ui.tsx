import * as RTooltip from '@radix-ui/react-tooltip';
import { clsx } from 'clsx';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export const cx = clsx;

type Variant = 'primary' | 'ghost' | 'outline' | 'danger';

export function Button({
  variant = 'outline',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex items-center gap-1.5 rounded-md font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-accent',
        size === 'sm' ? 'h-7 px-2 text-xs' : 'h-8 px-3 text-[13px]',
        variant === 'primary' && 'bg-accent text-white hover:bg-accent/90',
        variant === 'outline' && 'border border-line bg-panel hover:bg-raised',
        variant === 'ghost' && 'text-muted hover:text-fg hover:bg-raised',
        variant === 'danger' && 'text-del hover:bg-del/10',
        className,
      )}
      {...props}
    />
  );
}

export function Chip({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'add' | 'del' | 'warn';
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap',
        tone === 'neutral' && 'border-line bg-raised text-muted',
        tone === 'accent' && 'border-accent/30 bg-accent/10 text-accent-fg',
        tone === 'add' && 'border-add/30 bg-add/10 text-add',
        tone === 'del' && 'border-del/30 bg-del/10 text-del',
        tone === 'warn' && 'border-warn/30 bg-warn/10 text-warn',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Avatar({ login, size = 20 }: { login: string; size?: number }) {
  const known = login !== 'me' && login !== 'claude';
  return known ? (
    <img
      src={`https://github.com/${login}.png?size=${size * 2}`}
      alt=""
      width={size}
      height={size}
      className="rounded-full bg-raised"
    />
  ) : (
    <span
      style={{ width: size, height: size }}
      className={cx(
        'inline-grid place-items-center rounded-full text-[10px] font-semibold',
        login === 'claude' ? 'bg-accent/20 text-accent-fg' : 'bg-raised text-muted',
      )}
    >
      {login === 'claude' ? 'AI' : 'Me'}
    </span>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => (
  <kbd className="rounded border border-line bg-raised px-1.5 py-px font-mono text-[11px] text-muted">{children}</kbd>
);

export function Tip({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <RTooltip.Root delayDuration={300}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          sideOffset={6}
          className="z-50 rounded-md border border-line bg-panel px-2 py-1 text-xs shadow-lg"
        >
          {label}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

export function Diffstat({ add, del }: { add: number; del: number }) {
  return (
    <span className="font-mono text-xs tabular-nums">
      <span className="text-add">+{add}</span> <span className="text-del">−{del}</span>
    </span>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <p className="font-medium">{title}</p>
      <div className="mt-2 text-sm text-muted">{children}</div>
    </div>
  );
}
