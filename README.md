# Run Hack 2 — Relay Control

Mobile-first rehearsal for a running hackathon. Separate startup and indie leaderboards show distance, builds and judged scores; an organizer queue reviews suspected fair-play violations. The [event operating plan](docs/PLAN.md) compares three tracking approaches and lists technical questions for a Strava integration.

## Run locally

Use Node 22.18+ and npm:

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). To try it on a phone, use an authenticated HTTPS preview for sensor permissions (localhost is a browser exception; ordinary LAN HTTP does not qualify). No external setup is required for the simulated flow.

1. Open **Runner**. Pick a team and runner, simulate a marshal check-in and start the leg with the shown code. Only one teammate can be active. Tap out to end your leg; the next runner needs a new code at the handoff zone.
2. Simulate moving, slowing or stopping, or opt in to **Use phone sensors** (foreground GPS and optional motion). Try a runner interaction, teammate interaction or autonomous continuation. The demo sends metadata, not prompts, and does not contact an agent.
3. In **Organizer**, inspect the resulting incidents. Simulated prompts appear for review without automatically changing scores. For connected agent events, stationary prompts and prompts from anyone other than the active runner automatically start a two-minute no-distance-credit interval. Marshals can reverse it or replace it with a points deduction after review. Below-pace prompts go to review; missing motion alone cannot be penalized. The **Leaderboard** shows credited distance and any confirmed points deductions. Strava links are recap-only.
4. In **Organizer → Lap timing**, select **Phone-only**, **RFID**, or **Hybrid**. Select a team with an active runner to simulate chip reads in RFID or Hybrid mode; wait at least the displayed minimum lap time between crossings (45 seconds on the default 400 m course). Open a timed-lap summary on the **Leaderboard** to see each source. Hybrid timing review flags unmatched laps without overriding RFID scores.

See [Tracking options](docs/TRACKING-OPTIONS.md) for the hardware comparison and field rehearsal plan.

`npm test` checks the domain rules; `npm run lint` and `npm run build` validate the app.

## Dry-run connectors

For a private, single-process rehearsal only, set `RUNHACK_SHARED_DEMO=1` to share one demo race between pages and connectors. **Never set it on an open deployment:** the organizer and simulation controls are not production-authenticated. Use fake rosters and data. Default preview races are browser-isolated, memory-backed and can reset across server restarts or Vercel instances.

- `POST /api/agent/{devin|claude-code|codex|cursor|generic}`: use a distinct bearer per harness/member, configured via `RUNHACK_HOOK_BINDINGS` (JSON array with `harness`, `token`, `teamId`, `memberId`; tokens ≥24 chars; generate and store privately). Sample binding IDs: `startup-1`, `startup-1-1`. Team and member are taken from the binding, never trusted from sender payloads.
- Payload: `{"id":"stable-source-event-id","at":1780000000000,"kind":"human"}` using the actual original UTC epoch **milliseconds**. Kinds: `human`, `autonomous`, `usage`; optional `inputTokens` and `outputTokens` are reported metrics and never treated as human input. Source IDs must be retry-stable. Codex/Cursor and other providers need a collector or mapper that emits this schema.
- Claude Code: configure a command-runner `UserPromptSubmit` hook to run `node /absolute/path/scripts/claude-hook.mjs` with `RUNHACK_URL` and its member-specific `RUNHACK_HOOK_TOKEN`. The helper drops the original prompt before sending; it is a best-effort telemetry hook, not a gate.
- Devin: schedule or manually call `POST /api/devin/poll` using `RUNHACK_POLL_TOKEN` (≥24 chars). Configure a server-side `RUNHACK_DEVIN_API_KEY` and `RUNHACK_DEVIN_BINDINGS` (JSON array with `orgId`, `sessionId`, `accounts` mapping Devin user IDs to `{teamId,memberId}`). Polls configured sessions’ v3 user messages; ignores unknown actors, dedupes by source event, and reports truncated pages. Session discovery, production cursors/scheduling, approvals/reviews outside messages and live provider verification remain to do.
- Strava: `STRAVA_CLIENT_ID` and an approved `STRAVA_REDIRECT_URI` ending in `/api/strava/callback` enable the OAuth redirect and state check only. `STRAVA_WEBHOOK_VERIFY_TOKEN` enables subscription verification at `/api/strava/webhook`; callbacks are acknowledged but not persisted or imported. **Do not register a production subscription with this prototype.** Try the synthetic leg sync in Runner; the demo board shows only synthetic cross-checks. Manual activity links are recap-only. Set `NEXT_PUBLIC_STRAVA_STARTUP_CLUB_URL` and `NEXT_PUBLIC_STRAVA_INDIE_CLUB_URL` before building to link to the actual native division clubs.
- RFID: `POST /api/rfid` with `Authorization: Bearer …` and payload `{"readerId":"finish","tagId":"tag-001","timestamp":1780000000000}` (original UTC epoch milliseconds). Configure `RUNHACK_RFID_TOKEN` (≥24 chars), `RUNHACK_RFID_READER_ID` and `RUNHACK_RFID_TAGS` (JSON object mapping tags to roster member IDs, e.g. `{"tag-001":"startup-1-1"}`). The vendor adapter must send passings in timestamp order. The endpoint returns `armed`, `lap`, or `ignored`; the live reader token disables chip simulation. Switch timing mode before reading.
- Phone course: the default is a synthetic 400 m loop, not a surveyed venue. Set `RUNHACK_PHONE_GATES` to a JSON array of `[latitude,longitude]` pairs starting with the finish, then intermediate checkpoints in travel order. Set `RUNHACK_LAP_METRES` to the measured circuit length. Run a permission and GPS coverage rehearsal before relying on it.

## Not race-day ready

The preview uses synthetic opponents, in-memory lap timing, a provisional brisk-walk threshold and a manual exchange witness (not a venue geofence). It is not a trustworthy timing system or an input blocker. No vendor adapter, authenticated runner/organizer roles, durable audit store, native background tracking, approved device identity/attestation, or managed harness gateway is shipped. Real devices, providers and venue timing must be rehearsed before using evidence for sanctions.
