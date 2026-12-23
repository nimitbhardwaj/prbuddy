import { query } from '@anthropic-ai/claude-agent-sdk';
import { type Agent, decide } from '@/agent/adapter';
import { type ClaudeState, onClaudeMessage } from '@/agent/claude-events';
import { PrbuddyError } from '@/core/errors';

/**
 * The Claude Code executable for the SDK. The compiled prbuddy binary can't carry the SDK's bundled native
 * one, so use $PRBUDDY_CLAUDE or the user's installed `claude`; when neither exists (e.g. running from
 * source), the SDK finds its own copy in node_modules.
 */
export function claudeExecutable(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.PRBUDDY_CLAUDE || Bun.which('claude', { PATH: env.PATH ?? '' }) || undefined;
}

/** Claude Code through the Agent SDK, on the user's own Claude login or provider settings. */
export const claudeAgent: Agent = {
  name: 'claude',
  canResume: true,
  async run(run) {
    const state: ClaudeState = { text: '' };
    const q = query({
      prompt: run.prompt,
      options: {
        cwd: run.root,
        abortController: run.abort,
        env: run.env,
        pathToClaudeCodeExecutable: claudeExecutable(),
        ...(run.sessionId ? { resume: run.sessionId } : {}),
        // No project/user settings: their allow rules could widen what the agent may do here.
        settingSources: [],
        permissionMode: 'default',
        canUseTool: async (tool, input) => {
          const d = decide(run.mode, run.root, tool, input);
          if (d.allow) return { behavior: 'allow', updatedInput: input };
          run.emit({ type: 'status', text: `denied ${tool}: ${d.reason}` });
          return { behavior: 'deny', message: d.reason };
        },
      },
    });
    for await (const message of q) onClaudeMessage(message, state, run.emit);
    if (state.error) throw new PrbuddyError('external', `claude: ${state.error}`);
    return { sessionId: state.sessionId, text: state.text };
  },
};
