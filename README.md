# Run Hack 2 — Relay Control

Mobile-first rehearsal for a running hackathon. Separate startup and indie leaderboards show distance, builds and judged scores; an organizer queue reviews suspected fair-play violations. The [event operating plan](docs/PLAN.md) compares three tracking approaches and lists technical questions for a Strava integration.

## Race day

The live event runs in race mode: real rosters, organizer sign-in, a stadium board at `/stadium`, the race desk at `/desk` and the runner phone page at `/track`. See [Race day](docs/RACE-DAY.md). The quality contract is in [CONSTRAINTS.md](CONSTRAINTS.md).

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

## Private model proxy rehearsal

Set `RUNHACK_SHARED_DEMO=1` on a private, single-process instance. Configure `RUNHACK_MODEL_BINDINGS` as a JSON array of `{token,teamId,memberId,harness?}`. Issue a separate private key (at least 24 characters) per runner or runner/harness. Do not share a key between teammates: the organizer resolves the runner from the key, not from request data.

- OpenAI-compatible: use the preview origin plus `/v1` as the provider base and the runner key as bearer. Supports `POST /v1/chat/completions` and `POST /v1/responses`, including SSE. Set `OPENAI_API_KEY` on the server.
- Anthropic: use the preview origin as the Anthropic base and the runner key as `x-api-key` or bearer. Supports `POST /v1/messages`, including SSE. Set `ANTHROPIC_API_KEY` on the server.
- The optional server-only `RUNHACK_OPENAI_BASE_URL` and `RUNHACK_ANTHROPIC_BASE_URL` default to the corresponding upstream provider's `/v1` base. Use HTTPS unless the mock upstream is on loopback. Clients cannot supply upstream host or account headers.
- Start a leg and send moving samples on the Runner page. The proxy requires the key to belong to the active runner and the latest sample to be no more than 15 seconds old and at or above race pace. New model calls recheck the gate; an already forwarded call is not stopped at handoff. Model calls are usage, not evidence of human prompts.
- Structured `runhack_model_request` logs include team, runner, UTC time, harness, model, motion, status and provider-reported input/output tokens when available. Harness attribution uses the optional binding first, then recognized `x-runhack-harness`, then User-Agent, otherwise `generic`. Headers are advisory; set `harness` on a binding for organizer-assigned attribution. Prompts and keys are not logged.
- The proxy does not implement provider account management, model discovery, WebSockets, or hosted vendor integration. It cannot force a client to use it or isolate shared upstream projects.

### Bring your own provider key (BYOK)

The organizer's provider keys are the default. To require team-supplied keys for selected teams, set server-side `RUNHACK_BYOK_TEAMS` to a JSON array of team IDs, for example `["startup-1"]`. This applies to every runner and model endpoint for those teams. Leave the variable unset or blank to use organizer keys for all teams. A non-blank value must list at least one known team and cannot contain unknown team IDs; invalid configuration returns **503** rather than falling back to organizer billing.

Keep using the Run Hack runner key in `Authorization: Bearer …` or `x-api-key`. On **every** model request, send the provider API key separately in `x-runhack-upstream-key`: an OpenAI-compatible provider key for Chat Completions or Responses, or an Anthropic key for Messages. A team outside the list gets **403** if it sends the header. A listed team gets **401** if the header is missing or empty; the proxy never falls back to the organizer's key for that team. Runner and motion checks still apply.

Use HTTPS to reach the private gateway. It uses the team-supplied key only as upstream authentication and does not log or store it. The team key and the BYOK header itself are not forwarded. Only submit provider keys to an organizer you trust: the gateway operator chooses the upstream base URLs, so verify those destinations and keep request headers out of client, proxy, and infrastructure logs. Store credentials in local secret tooling, not committed harness config. Sign-in subscriptions are not part of this mode.

Add the header to the harness's existing gateway configuration; do not replace the Run Hack runner key. These are configuration paths, not claims of live BYOK billing verification.

| Harness | Where to add `x-runhack-upstream-key` |
| --- | --- |
| [Claude Code](https://code.claude.com/docs/en/llm-gateway-connect.md#send-additional-headers) | Inject `ANTHROPIC_CUSTOM_HEADERS="x-runhack-upstream-key: ${RUNHACK_PROVIDER_KEY}"` in the CLI environment, retaining the gateway base URL and runner credential. |
| [Codex](https://developers.openai.com/codex/config-reference) | In the configured gateway provider, set `env_http_headers = { "x-runhack-upstream-key" = "RUNHACK_PROVIDER_KEY" }` and keep `env_key` pointing at the runner-key variable. |
| Cursor | No native way to send this separate header to the gateway was verified. The gateway's BYOK mode is not verified for Cursor. |
| [Factory / Droid](https://docs.factory.ai/cli/configuration/byok#using-extraheaders) | Add the header to the gateway model's `customModels[].extraHeaders`. Inject its value into private local settings; do not assume `extraHeaders` expands environment references. Keep the runner key in `apiKey`. |
| [Pi](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/models.md) | In the gateway provider entry in `models.json`, set `headers` to `{"x-runhack-upstream-key":"$RUNHACK_PROVIDER_KEY"}`. Keep the runner key in `apiKey`. |
| [OpenCode](https://opencode.ai/docs/providers/#requests) | Add `"x-runhack-upstream-key": "{env:RUNHACK_PROVIDER_KEY}"` to the gateway provider's `headers` map (or `options.headers` in older OpenCode configurations using `provider` and `options`). Keep the runner key in the provider's `apiKey` setting. |
| [T3 Code](https://github.com/pingdotgg/t3code) | For threads using its Codex backend, use the Codex provider configuration above in the backend's `CODEX_HOME`. Other backends need their own support for the header. |
| Devin | The separate Devin relay below uses the organizer's Devin service credential; the model-proxy BYOK header does not apply to hosted Devin sessions. |

### Devin prompt relay and ACU usage

- Submit `{"prompt":"…"}` to `POST /api/devin/relay` using the same runner key and motion checks as the model proxy. Set `RUNHACK_DEVIN_RELAY_BINDINGS` to a JSON array of `{orgId,sessionId,teamId}` with one existing session per relay team. The gateway calls the [Devin v3 messages API](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions-messages.md), which can resume a suspended session. The runner cannot select the destination or send as another Devin user. `runhack_devin_relay` logs attribution, eligibility and delivery status without recording prompts or credentials. Direct messages in the Devin UI are not gated.
- On the server, set `RUNHACK_DEVIN_API_KEY` (or `DEVIN_API_KEY`) to a Devin credential with `ManageOrgSessions` for relay and `ViewOrgSessions` for usage. Do not give this credential to runners.
- Call `POST /api/devin/usage` using the poller bearer (`RUNHACK_POLL_TOKEN`). It reads `acus_consumed` from the [v3 session detail API](https://docs.devin.ai/api-reference/v3/sessions/get-organizations-session.md), rather than the Enterprise consumption endpoint. Usage polls the relay bindings by default; set `RUNHACK_DEVIN_ACU_BINDINGS` to override the usage list if polling additional sessions. ACU bindings are read-only and never authorize prompt relay. Import once before sending race prompts to establish a baseline, then poll to add increases without counting repeat readings. The in-memory snapshot exposes `devinAcusByTeam` separately from model tokens; deltas include all work on each configured session since its baseline, not just work initiated by individual runners. Use dedicated race sessions.

## Not race-day ready

The preview uses synthetic opponents, in-memory lap timing, a provisional brisk-walk threshold and a manual exchange witness (not a venue geofence). The proxy only gates requests routed through it, and the shared rehearsal dashboard is not production-authenticated. Do not expose it publicly or use live rosters. No RFID vendor adapter, authenticated runner/organizer roles, durable audit store, native background tracking or approved device identity/attestation is shipped. Real devices, providers and venue timing must be rehearsed before using evidence for sanctions.
