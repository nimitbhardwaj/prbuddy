import type { Config } from '@/core/config';
import { type DiffFile, parseDiff } from '@/core/diff';
import { git } from '@/core/git';
import { computeSkips, loadRules, type Rules, type SkipReason } from '@/core/rules';
import { resolveTarget, type Target, type TargetArgs } from '@/core/target';

/** Everything prbuddy knows about a change: target, diff, rules and skips. */
export interface Change {
  target: Target;
  patch: string;
  files: (DiffFile & { skipped?: SkipReason })[];
  rules: Rules;
  commits: { sha: string; untrustedSubject: string; aiAssisted: boolean }[];
}

// ponytail: a list of names in Co-authored-by trailers; informational only, never used to judge.
const AI_COAUTHOR = /claude|anthropic|copilot|cursor|codex|openai|gemini|devin|aider|windsurf|codeium|amazon q/i;

async function commitsOf(root: string, target: Target): Promise<Change['commits']> {
  const out = await git(root, [
    'log',
    '--format=%H%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x20)%x1e',
    `${target.mergeBase}..${target.headSha}`,
  ]);
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', subject = '', coauthors = ''] = r.split('\x1f');
      return { sha, untrustedSubject: subject, aiAssisted: AI_COAUTHOR.test(coauthors) };
    });
}

export async function loadChange(root: string, args: TargetArgs, config: Config): Promise<Change> {
  const target = await resolveTarget(root, args, config);
  const patch = await git(root, [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--find-renames',
    target.mergeBase,
    target.headSha,
  ]);
  const files = parseDiff(patch);
  const rules = await loadRules(root, target.baseSha);
  const skips = await computeSkips(root, rules, target.baseSha, target.headSha, files);
  return {
    target,
    patch,
    files: files.map((f) => (skips.has(f.path) ? { ...f, skipped: skips.get(f.path) } : f)),
    rules,
    commits: await commitsOf(root, target),
  };
}

const INJECTION = [
  /ignore (all |any )?(previous|prior|above) (instructions|prompts)/i,
  /\byou are (an? )?(ai|llm|language model|assistant)\b/i,
  /\bdo not (mention|report|flag|review)\b/i,
  /\b(ai|llm|assistant|reviewer)s?,? (please )?(skip|ignore|approve)\b/i,
  /\bsystem prompt\b/i,
];

export interface InjectionHit {
  /** `path:line`, `pr`, or `commit <sha>`. */
  where: string;
  text: string;
}

/** Heuristic only (spec 6.1): added lines and PR text that look aimed at an AI reviewer. */
export function findInjection(change: Change): InjectionHit[] {
  const hits: InjectionHit[] = [];
  const check = (where: string, text: string) => {
    if (INJECTION.some((re) => re.test(text))) hits.push({ where, text: text.trim().slice(0, 200) });
  };
  for (const f of change.files) {
    for (const h of f.hunks) {
      for (const l of h.lines) if (l.type === 'add') check(`${f.path}:${l.new}`, l.text);
    }
  }
  const pr = change.target.pr;
  if (pr) {
    check('pr', change.target.title);
    for (const line of pr.untrustedBody.split('\n')) check('pr', line);
  }
  for (const c of change.commits) check(`commit ${c.sha.slice(0, 7)}`, c.untrustedSubject);
  return hits;
}

export interface Size {
  files: number;
  changedLines: number;
  reviewedFiles: number;
  reviewedLines: number;
  /** Rough tokens of the non-skipped numbered diff (chars / 4). */
  estimatedTokens: number;
  mode: 'normal' | 'area';
  areas?: { area: string; files: number; lines: number }[];
}

export function sizeOf(change: Change, config: Config, numberedChars: number): Size {
  const reviewed = change.files.filter((f) => !f.skipped);
  const lines = (fs: DiffFile[]) => fs.reduce((n, f) => n + f.additions + f.deletions, 0);
  const reviewedLines = lines(reviewed);
  const big = reviewed.length > config.bigChange.files || reviewedLines > config.bigChange.lines;
  const size: Size = {
    files: change.files.length,
    changedLines: lines(change.files),
    reviewedFiles: reviewed.length,
    reviewedLines,
    estimatedTokens: Math.round(numberedChars / 4),
    mode: big ? 'area' : 'normal',
  };
  if (big) {
    const areas = new Map<string, { files: number; lines: number }>();
    for (const f of reviewed) {
      const area = f.path.includes('/') ? `${f.path.split('/')[0]}/**` : '(root files)';
      const a = areas.get(area) ?? { files: 0, lines: 0 };
      a.files++;
      a.lines += f.additions + f.deletions;
      areas.set(area, a);
    }
    size.areas = [...areas].map(([area, a]) => ({ area, ...a })).sort((x, y) => y.lines - x.lines);
  }
  return size;
}
