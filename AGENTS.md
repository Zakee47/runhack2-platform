# Agents

Read CONSTRAINTS.md before writing code. Do not weaken it to make a change pass.

- `npm run check:fast` after an edit, `npm run check:task` before handing work back, `npm run check:full` is what CI runs.
- Race rules live in `lib/` as pure functions that take `now`; routes stay thin. Every race-mode mutation goes through `lib/journal.ts`.
- A runner change is a tap-out in the handoff zone. There is no physical baton; never word it as one.
