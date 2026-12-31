# Race day

Race mode is the live event: real teams, real runners, signed-in organizers and a journal on disk. The rehearsal described in the README is unchanged and is what runs when `RUNHACK_RACE` is not set.

## Run it

Race mode keeps the race in one long-lived Node process and appends every change to one journal file before acknowledging it. Run it on a single machine or container with a persistent disk (`npm run build && npm start`). It is not built for serverless hosting: two instances would hold two races.

| Variable | Needed | What it is |
| --- | --- | --- |
| `RUNHACK_RACE=1` | yes | Turns race mode on. Simulated runners, chips, agents and rehearsal handoff codes are refused. |
| `RUNHACK_RACE_START` | yes | Scheduled start, ISO 8601. The race itself starts when the organizer presses **Start race**. |
| `RUNHACK_JOURNAL` | yes | Path of the journal file. Restarting the server replays it and rebuilds the same race. |
| `RUNHACK_ORGANIZER_TOKEN` | yes | 24+ characters. Organizers and marshals sign in to `/desk` with it. |
| `RUNHACK_HANDOFF_ZONE` | for phone taps | `lat,lng,radius-in-metres` of the handoff zone. |
| `RUNHACK_PHONE_GATES`, `RUNHACK_LAP_METRES` | optional | Lap gates as `[[lat,lng],…]` and the course length. Without gates, laps are timed by chip mat only. |
| `RUNHACK_HANDOFF_TOKEN` | for kiosk or mat | Bearer token for `POST /api/handoff`. |
| `RUNHACK_GITHUB_WEBHOOK_SECRET` | for GitHub | 24+ characters. Secret of the organization webhook. |
| `RUNHACK_DEVIN_API_KEY` or `RUNHACK_DEVIN_KEYS` | for Devin | One key, or `{"team-id":"key"}`, able to read the linked Devin organizations. `RUNHACK_POLL_TOKEN` protects `POST /api/devin/poll`; call it every 15 to 30 seconds. |

The server refuses to start a race when the first four are missing or too short. Sign-in is refused over plain HTTP except on localhost, so serve it behind HTTPS.

## Pages

| Page | Who | What |
| --- | --- | --- |
| `/stadium` | Jumbotron | Clock, both divisions, live feed. No input needed: open the URL in whatever drives the screen. `?division=Startup` or `?division=Indie` shows one division. Sizes scale with the screen width. |
| `/desk` | Organizers, marshals | Race clock, roster, check-in, pairing, marshal taps, incidents and the review queue. |
| `/track` | Runners | Pair the phone once, then **Tap in** and **Tap out**. Shows the team's review items with a **Dispute** button. |

## The day before

1. Add each team at `/desk` (up to 20 Startup and 20 Indie, three runners each).
2. For each runner enter the GitHub login and, for Devin teams, the Devin user ID. This binding is what lets a prompt or a push from a teammate who is not on track be told apart from the active runner's.
3. Link each team to the GitHub organization or repository the organizers admin, and to its Devin organization. Add one organization webhook pointing at `/api/github/webhook` with content type `application/json`, the secret above, and the push and pull request events.
4. Check runners in and pair them. **Phone** gives a code the runner enters at `/track`. **Tool** gives a one-line command for the runner's machine or cloud workspace.
5. Pre-test: each paired tool shows "last event" on the desk after `~/.runhack/runhack test`. A runner can pair more than one tool; each keeps its own token. A team with no connection is marked "marshal watches".

## Connecting a coding tool

The command from the desk (`curl …/api/connect/CODE | sh`) installs `~/.runhack/runhack` and a private token, and for Claude Code, Codex, Factory and Cursor adds a prompt hook to the tool's settings. The hook reports that a prompt happened and when. It never reads the hook input, so prompt text does not leave the machine. Events that cannot be sent are queued and sent with the next one.

Any other harness, including a startup's own, calls the same contract when a person submits a prompt:

```sh
~/.runhack/runhack prompt
# or directly
curl -X POST https://HOST/api/agent/custom -H "authorization: Bearer TOKEN" \
  -H 'content-type: application/json' -d '{"id":"stable-event-id","at":1780000000000,"kind":"human"}'
```

`kind` is `human`, `autonomous` or `usage`. The team and runner come from the token, never from the payload. Anything else in the payload is dropped before it is stored.

## Handoffs

Every method produces the same event, so they can be mixed on the day:

| Method | Source | Check |
| --- | --- | --- |
| `geofence` | Runner's phone at `/track` | Fresh location fix whose reported position is inside the zone circle, 50 m accuracy or better. No allowance is added for GPS error, so a tap that reads outside goes to the handoff marshal |
| `marshal` | Marshal's tablet at `/desk` | Organizer sign-in |
| `kiosk` | NFC or QR reader | `POST /api/handoff` `{"method":"kiosk","action":"in","memberId":"…"}` with the handoff token |
| `rfid-mat` | Chip mat | `POST /api/handoff` `{"method":"rfid-mat","action":"in","tagId":"…"}`; tags map to runners in `RUNHACK_RFID_TAGS` |

Tapping in ends the teammate's leg in the same step, so a handoff is one tap. A lap not finished at tap-out does not count.

## Rules the server applies

- A prompt while stationary, from a runner who is not on track, or with nobody on track starts a two-minute no-credit hold automatically. A marshal can reverse it.
- A prompt below brisk-walk pace, a stop over 30 seconds and anything a marshal files go to the review queue. Points deductions need a marshal.
- Missing motion data alone never penalizes. A team with no connected tool is watched by a marshal instead.
- A team can dispute an item from `/track`. A disputed marshal-observed item goes against the team unless telemetry covers that moment (a paired tool or readable Devin sessions for that runner): without it the desk refuses to dismiss the item, and the marshal confirms it.
- Nothing before the start, during a pause or after the finish is credited or ruled on. A pause moves the finish back by its length.

The full list of invariants and the tests that hold them is in [CONSTRAINTS.md](../CONSTRAINTS.md).

## Not yet proven

- The hook installer was run end to end against a Claude Code settings file only. The Codex, Factory and Cursor hook file formats follow their documentation and have not been run against the real tools.
- Pi, OpenCode and T3 have no verified prompt hook, so they use the manual contract above.
- Devin session discovery has not been run against a live Devin organization.
- Phone geofence taps have not been walked on a real track.
