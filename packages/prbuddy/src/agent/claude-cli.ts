import type { Agent, Mode } from '@/agent/adapter';
import { type ClaudeState, onClaudeMessage } from '@/agent/claude-events';
import { PrbuddyError } from '@/core/errors';

/** The same policy as `decide`, as Claude Code allow rules; `dontAsk` denies everything else. */
export function allowedTools(mode: Mode): string[] {
  // Scoped to the repo like `allowRead`: a bare `Read` would allow any file on disk. Read rules cover Glob and Grep.
  const read = ['Read(./**)', 'Bash(prbuddy show:*)', 'Bash(prbuddy diff:*)', 'Bash(prbuddy grep:*)'];
  if (mode === 'ask') return read;
  return [
    ...read,
    'Bash(prbuddy save:*)',
    'Bash(prbuddy skill show:*)',
    'Write(./.prbuddy/reviews/*/draft/**)',
    'Edit(./.prbuddy/reviews/*/draft/**)',
  ];
}

/** The user's installed `claude` binary: `claude -p --output-format stream-json`. */
export const claudeCliAgent: Agent = {
  name: 'claude-cli',
  canResume: true,
  async run(run) {
    const bin = process.env.PRBUDDY_CLAUDE ?? 'claude';
    const args = [bin, '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk'];
    // Like the SDK's `settingSources: []`: your own allow rules must not widen what the agent may do here.
    args.push('--setting-sources', '');
    args.push('--allowedTools', ...allowedTools(run.mode));
    if (run.sessionId) args.push('--resume', run.sessionId);
    let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
    try {
      proc = Bun.spawn(args, {
        cwd: run.root,
        env: run.env,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        signal: run.abort?.signal,
      });
    } catch {
      throw new PrbuddyError('external', '`claude` is not installed or not on PATH');
    }
    proc.stdin.write(run.prompt);
    await proc.stdin.end();
    const state: ClaudeState = { text: '' };
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) onClaudeMessage(JSON.parse(line), state, run.emit);
        nl = buffer.indexOf('\n');
      }
    }
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    if (code !== 0 || state.error)
      throw new PrbuddyError('external', `claude: ${state.error || err.trim() || `exit ${code}`}`);
    return { sessionId: state.sessionId, text: state.text };
  },
};
