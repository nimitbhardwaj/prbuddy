import { Bot } from 'lucide-react';

export const AiBanner = () => (
  <p className="mb-6 flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/5 px-3 py-2 text-xs text-muted">
    <Bot size={14} className="text-accent-fg" /> Written by AI. The diff in Files is the source of truth.
  </p>
);
