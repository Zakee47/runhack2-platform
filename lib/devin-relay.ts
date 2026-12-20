import { randomUUID } from 'node:crypto';
import { devinSessionBindings, devinSessionUrl } from './devin-sessions.ts';
import { object } from './model-usage.ts';
import { binding, eligibility, readBody } from './runner-gateway.ts';
import type { Motion, Race } from './race.ts';

interface RelayRecord {
  requestId: string;
  harness: 'devin';
  teamId: string | null;
  runnerId: string | null;
  utc: string;
  motion: Motion;
}

interface RelayOptions {
  race: () => Race | undefined;
  env: Record<string, string | undefined>;
  now: () => number;
  fetch: typeof fetch;
  log: (record: RelayRecord & { status: number; upstreamStatus?: number }) => void;
}

export async function relayDevinPrompt(request: Request, options: RelayOptions) {
  const record: RelayRecord = {
    requestId: randomUUID(), harness: 'devin', teamId: null, runnerId: null,
    utc: new Date(options.now()).toISOString(), motion: 'Unknown',
  };
  function finish(status: number, error?: string, upstreamStatus?: number) {
    options.log({ ...record, status, ...(upstreamStatus === undefined ? {} : { upstreamStatus }) });
    return Response.json(error ? { error } : { accepted: true }, { status, headers: { 'cache-control': 'no-store' } });
  }

  let identity;
  let race;
  try {
    identity = binding(request.headers, options.env.RUNHACK_MODEL_BINDINGS);
    if (identity) race = options.race();
  } catch { return finish(503, 'Devin relay configuration is invalid.'); }
  if (!identity) return finish(401, 'A valid Run Hack team key is required.');
  record.teamId = identity.teamId;
  record.runnerId = identity.memberId;
  if (!race) return finish(503, 'The shared Run Hack rehearsal is disabled.');
  function gate() {
    const at = options.now();
    record.utc = new Date(at).toISOString();
    const { motion, denied } = eligibility(race!, identity!, at);
    record.motion = motion;
    return denied;
  }

  let denied = gate();
  if (denied) return finish(403, denied);
  let prompt;
  try {
    const raw = await readBody(request, 16_384);
    if (raw === null) return finish(413, 'Request exceeds the 16 KiB limit.');
    prompt = object(JSON.parse(raw))?.prompt;
  } catch { return finish(400, 'Expected a JSON object containing a prompt.'); }
  if (typeof prompt !== 'string' || !prompt.trim()) return finish(400, 'A non-empty prompt is required.');
  const apiKey = options.env.RUNHACK_DEVIN_API_KEY ?? options.env.DEVIN_API_KEY;
  let sessions;
  try {
    sessions = devinSessionBindings(options.env.RUNHACK_DEVIN_RELAY_BINDINGS ?? options.env.RUNHACK_DEVIN_ACU_BINDINGS, race);
  } catch { return finish(503, 'Devin relay configuration is invalid.'); }
  const matches = sessions.filter(session => session.teamId === identity.teamId);
  if (!apiKey || matches.length !== 1) return finish(503, 'The team needs exactly one configured Devin relay session.');

  denied = gate();
  if (denied) return finish(403, denied);
  let response;
  try {
    response = await options.fetch(`${devinSessionUrl(matches[0])}/messages`, {
      method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: prompt }), redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    });
  } catch { return finish(502, 'The Devin message endpoint could not be reached.'); }
  void response.body?.cancel().catch(() => {});
  if (!response.ok) return finish(502, 'Devin did not accept the message.', response.status);
  return finish(200, undefined, response.status);
}
