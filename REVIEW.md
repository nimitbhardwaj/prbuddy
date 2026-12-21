# How we review prbuddy

## Walkthrough

- Explain more: each section should say what the code does, why it is built that way, and what to check, in plain words.
- Keep the code too: show the key lines as evidence after the explanation. Aim for a mix, not a wall of text and not a re-ordered diff.

## Suggestions

- Focus on bugs, security, data loss, broken error handling and performance of the web UI.
- Skip style and naming; Biome covers formatting.

## Skip

Unit tests and their helpers are not reviewed.

- `**/*.test.ts`
- `**/*.test.tsx`
- `packages/prbuddy/src/testing.ts`
- `packages/web/src/test-data.ts`
- `packages/web/happydom.ts`
