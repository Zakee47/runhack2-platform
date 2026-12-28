# Constraints

The quality bar for Run Hack 2. It is a contract: a change that cannot meet it is fixed, or
routed through a dated exception below. It is never met by editing this file down.
`scripts/floor-guard.mjs` reads every diff for that move.

## Floor

Always on, checked on the lines a change adds or removes (`npm run check:floor`).

- No new suppression comments: a type or lint finding is fixed, not silenced.
- No unfinished work: no not-implemented throws, empty catch blocks or to-do markers.
- No easier tests: no skipped tests, deleted test files or removed assertions without an exception.
- No secrets in source: tokens, pairing codes and webhook secrets come from the environment.
- No weakening of this file: a rule or threshold changes only with an exception row.

## Enforced

| ID | Constraint | Command | Stage |
| --- | --- | --- | --- |
| C1 | Types: 0 errors under `strict` | `npm run typecheck` | fast |
| C2 | Lint: 0 errors, 0 warnings | `npm run lint` | fast |
| C3 | Floor guard clean against `origin/main` | `npm run check:floor` | fast |
| C4 | Tests: 0 failing | `npm test` | task |
| C5 | Dependencies: 0 high or critical advisories (external: npm advisory database) | `npm run check:deps` | full |
| C6 | Production build succeeds | `npm run build` | CI |

Stages: `check:fast` after an edit, `check:task` before handing work back, `check:full` and the
build in CI (`.github/workflows/ci.yml`).

## Race invariants

Rules of the race that code must not break. Each one is pinned by the named test in
`tests/invariants.test.mts`; a change that needs that test edited is a rule change and needs Zak.

| ID | Invariant |
| --- | --- |
| R1 | A human prompt is stored as its fact, UTC time and sender only. Prompt text, file paths, repository contents and model output are never stored, logged or journalled. |
| R2 | A team has exactly 3 runners and at most 1 active runner at any instant. |
| R3 | A runner change is a tap-out in the handoff zone, verified by the runner's phone geofence, a kiosk, a chip mat or a marshal. No physical baton exists. |
| R4 | A lap not completed when its runner taps out does not count. |
| R5 | A division holds at most 20 teams: 20 startup and 20 indie. |
| R6 | Indie teams connect Devin only. Startup teams connect any supported harness or their own custom one. |
| R7 | An automatic sanction is only ever a prospective 120 second no-credit interval, and only for a human prompt while stationary, from a non-active runner, or with no active runner. |
| R8 | A points deduction exists only after a marshal confirms it. Missing motion evidence alone never sanctions. |
| R9 | A stop longer than 30 seconds and a prompt below brisk-walk pace (1.4 m/s) go to the marshal queue, not to an automatic sanction. |
| R10 | A harness that reports nothing is opaque: its team is marked for marshal observation, and telemetry is never invented for it. |
| R11 | A disputed marshal-observed incident is overturned only with telemetry evidence covering that moment. With none, it stands against the team. |
| R12 | The public board carries no pending allegation, handoff code, token, position trace or contact detail. |
| R13 | Pairing codes and connection tokens are stored and journalled as SHA-256 hashes, compared in constant time, and a pairing code works once. |
| R14 | In race mode every state change is appended to the journal before it is acknowledged, and replaying the journal rebuilds the same race. Strava and Devin usage imports are advisory, re-importable and outside the journal. |
| R15 | In race mode no simulated or synthetic event is accepted. |
| R16 | The platform sends no email. No mail dependency, SMTP client or mail API call exists in the tree. |
| R17 | One clock, owned by the organizer, starts, pauses and finishes the race. Nothing before the start, during a pause or after the finish is credited or ruled on, and a pause moves the finish back by its length. |

## Measured, not yet enforced

| Metric | Baseline | Target | Why not enforced |
| --- | --- | --- | --- |
| Line coverage of `lib/` | not measured | at least 80 | No coverage tool is wired; add `--experimental-test-coverage` thresholds once the race-day modules settle. |
| Stadium board LCP on venue wifi | not measured | at most 2500 ms | Needs the venue network; measure at the rehearsal. |

## Exceptions

None. An exception is a row here with an ID, the rule it relaxes, an owner and an expiry date.
