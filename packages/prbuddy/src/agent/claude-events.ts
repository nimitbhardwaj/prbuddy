import type { StreamEvent } from '@/commands/define';

/** State while reading Claude Code messages (Agent SDK objects and `claude -p` stream-json lines share a shape). */
export interface ClaudeState {
  sessionId?: string;
  text: string;
  error?: string;
}

interface Block {
  type: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
}

function toolDetail(input: Record<string, unknown> = {}): string {
  const v = input.command ?? input.file_path ?? input.pattern ?? input.path ?? '';
  return String(v).slice(0, 120);
}

function onBlock(block: Block, state: ClaudeState, emit: (e: StreamEvent) => void): void {
  if (block.type === 'text' && block.text) {
    const sep = state.text && !state.text.endsWith('\n') ? '\n\n' : '';
    state.text += sep + block.text;
    emit({ type: 'text', text: sep + block.text });
  } else if (block.type === 'tool_use') {
    emit({ type: 'tool', name: block.name ?? 'tool', detail: toolDetail(block.input) });
  }
}

export function onClaudeMessage(raw: unknown, state: ClaudeState, emit: (e: StreamEvent) => void): void {
  const m = raw as {
    type?: string;
    subtype?: string;
    session_id?: string;
    message?: { content?: Block[] };
    result?: string;
    is_error?: boolean;
  };
  if (m.session_id) state.sessionId = m.session_id;
  if (m.type === 'assistant') for (const block of m.message?.content ?? []) onBlock(block, state, emit);
  if (m.type === 'result' && (m.subtype !== 'success' || m.is_error)) {
    state.error = m.result || `the agent stopped (${m.subtype})`;
  }
}
