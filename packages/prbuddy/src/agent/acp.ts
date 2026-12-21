import * as acp from '@agentclientprotocol/sdk';
import { type Agent, type AgentRun, allowCommand, allowRead, allowWrite, type Decision } from '@/agent/adapter';
import { PrbuddyError } from '@/core/errors';

type PermissionRequest = acp.RequestPermissionRequest;

/** ACP tool calls carry a kind instead of a tool name; map them onto the same policy. */
export function decideAcp(run: Pick<AgentRun, 'mode' | 'root'>, req: PermissionRequest): Decision {
  const call = req.toolCall;
  const input = (call.rawInput ?? {}) as Record<string, unknown>;
  switch (call.kind) {
    case 'read':
    case 'search': {
      // Locations are optional in ACP: a read that doesn't say where can't be checked, so it's refused.
      const paths = (call.locations ?? []).map((l) => l.path);
      if (paths.length === 0) return { allow: false, reason: 'read without a file location' };
      return paths.map((p) => allowRead(run.root, p)).find((d) => !d.allow) ?? { allow: true };
    }
    case 'think':
      return { allow: true };
    case 'execute': {
      const cmd = input.command;
      return allowCommand(run.mode, Array.isArray(cmd) ? cmd.join(' ') : String(cmd ?? call.title ?? ''));
    }
    case 'edit': {
      const paths = (call.locations ?? []).map((l) => l.path);
      if (paths.length === 0) return { allow: false, reason: 'edit without a file location' };
      return paths.map((p) => allowWrite(run.mode, run.root, p)).find((d) => !d.allow) ?? { allow: true };
    }
    default:
      return { allow: false, reason: `${call.kind ?? 'this tool'} is not available in prbuddy ${run.mode}` };
  }
}

export function answer(req: PermissionRequest, d: Decision): acp.RequestPermissionResponse {
  // Never "allow always": a standing grant would let the agent's later calls skip prbuddy's check.
  const kinds = d.allow ? ['allow_once'] : ['reject_once', 'reject_always'];
  const option = kinds.map((k) => req.options.find((o) => o.kind === k)).find((o) => o !== undefined);
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } };
}

/** Emits one session update; returns answer text to append. */
function onUpdate(u: acp.SessionUpdate, run: AgentRun): string {
  if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
    run.emit({ type: 'text', text: u.content.text });
    return u.content.text;
  }
  if (u.sessionUpdate === 'tool_call') run.emit({ type: 'tool', name: u.kind ?? 'tool', detail: u.title });
  return '';
}

/** Any Agent Client Protocol agent (Gemini CLI, Codex, …) over stdio. A new session per run: no resume. */
export function acpAgent(cfg: { command: string; args: string[] }): Agent {
  return {
    name: 'acp',
    canResume: false,
    async run(run) {
      let proc: Bun.Subprocess<'pipe', 'pipe', 'inherit'>;
      try {
        proc = Bun.spawn([cfg.command, ...cfg.args], {
          cwd: run.root,
          env: run.env,
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'inherit',
          signal: run.abort?.signal,
        });
      } catch {
        throw new PrbuddyError('external', `${cfg.command} is not installed or not on PATH`);
      }
      const stdin = proc.stdin;
      const output = new WritableStream<Uint8Array>({
        write(chunk) {
          stdin.write(chunk);
          stdin.flush();
        },
        close() {
          stdin.end();
        },
      });
      const app = acp.client({ name: 'prbuddy' }).onRequest('session/request_permission', async ({ params: req }) => {
        const d = decideAcp(run, req);
        if (!d.allow) run.emit({ type: 'status', text: `denied ${req.toolCall.title ?? 'tool'}: ${d.reason}` });
        return answer(req, d);
      });
      let text = '';
      try {
        await app.connectWith(acp.ndJsonStream(output, proc.stdout), async (cx) => {
          await cx.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
          await cx.buildSession(run.root).withSession(async (session) => {
            const done = session.prompt(run.prompt);
            for (let msg = await session.nextUpdate(); msg.kind !== 'stop'; msg = await session.nextUpdate()) {
              text += onUpdate(msg.update, run);
            }
            await done;
          });
        });
      } finally {
        proc.kill();
      }
      return { text };
    },
  };
}
