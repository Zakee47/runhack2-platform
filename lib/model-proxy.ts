import { randomUUID } from 'node:crypto';
import { object, sseUsage, usageReader } from './model-usage.ts';
import type { ModelUsage } from './model-usage.ts';
import { ingest, modelHarnesses } from './race.ts';
import type { Activity, Harness, Motion, Race } from './race.ts';
import { binding, eligibility, readBody } from './runner-gateway.ts';

export type ModelEndpoint = 'chat/completions' | 'responses' | 'messages';
interface ProxyOptions {
  record?: (race: Race, event: Activity, now: number) => unknown;
  race: () => Race | undefined;
  env: Record<string, string | undefined>;
  now: () => number;
  fetch: typeof fetch;
  log: (record: RequestRecord) => void;
}
interface RequestRecord extends ModelUsage {
  requestId: string;
  endpoint: ModelEndpoint;
  utc: string;
  harness: Harness;
  teamId: string | null;
  runnerId: string | null;
  motion: Motion;
  model: string | null;
  status: number;
  outcome: 'rejected' | 'upstream-error' | 'complete' | 'cancelled' | 'interrupted';
}

const agents: [RegExp, Harness][] = [
  [/\bt3(?:[ -]?code)?\b/i, 't3'], [/\bclaude(?:[-_](?:cli|code)|\/)/i, 'claude-code'],
  [/\bcodex(?:\b|_)/i, 'codex'], [/\bcursor(?:\b|_)/i, 'cursor'],
  [/\b(?:factory|droid)(?:\b|_)/i, 'factory'], [/\bopencode(?:\b|_)/i, 'opencode'],
  [/\b(?:pi-coding-agent|pi\/)/i, 'pi'], [/\bdevin(?:\b|_)/i, 'devin'],
];

function harness(headers: Headers): Harness {
  const explicit = headers.get('x-runhack-harness')?.toLowerCase();
  const agent = headers.get('user-agent') ?? '';
  return modelHarnesses.find(name => name === explicit) ?? agents.find(([pattern]) => pattern.test(agent))?.[1] ?? 'generic';
}

function upstreamUrl(env: ProxyOptions['env'], endpoint: ModelEndpoint) {
  const anthropic = endpoint === 'messages';
  const base = new URL((anthropic ? env.RUNHACK_ANTHROPIC_BASE_URL : env.RUNHACK_OPENAI_BASE_URL) ||
    (anthropic ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1'));
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
    base.username || base.password || base.search || base.hash) throw new Error('Invalid upstream URL.');
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/${endpoint}`;
  return base;
}

export async function proxyModel(request: Request, endpoint: ModelEndpoint, options: ProxyOptions) {
  const requestId = randomUUID();
  let at = options.now();
  const anthropic = endpoint === 'messages';
  const record: RequestRecord = {
    requestId, endpoint, utc: new Date(at).toISOString(), harness: harness(request.headers),
    teamId: null, runnerId: null, motion: 'Unknown', model: null, status: 500, outcome: 'rejected',
  };
  const usage: ModelUsage = {};
  const readUsage = usageReader(usage, anthropic);
  let logged = false;
  let race: Race | undefined;
  let identity: ReturnType<typeof binding>;
  function finish(status: number, outcome: RequestRecord['outcome']) {
    if (logged) return;
    logged = true;
    if (race && identity && Object.keys(usage).length) {
      (options.record ?? ingest)(race, {
        ...usage, id: requestId, at, harness: record.harness, teamId: identity.teamId, memberId: identity.memberId, kind: 'usage',
      }, Math.max(at, options.now()));
    }
    options.log({ ...record, ...usage, status, outcome });
  }
  function error(status: number, type: string, message: string, outcome: RequestRecord['outcome'] = 'rejected') {
    finish(status, outcome);
    return Response.json(anthropic ? { type: 'error', error: { type, message } } :
      { error: { type, code: type, message, param: null } }, { status, headers: { 'cache-control': 'no-store' } });
  }
  try {
    identity = binding(request.headers, options.env.RUNHACK_MODEL_BINDINGS);
    if (identity) race = options.race();
  } catch { return error(503, 'api_error', 'Model proxy configuration is invalid.'); }
  if (!identity) return error(401, 'authentication_error', 'A valid Run Hack team key is required.');
  record.teamId = identity.teamId;
  record.runnerId = identity.memberId;
  record.harness = identity.harness ?? record.harness;
  if (!race) return error(503, 'api_error', 'The shared Run Hack rehearsal is disabled.');
  function gate() {
    at = options.now();
    record.utc = new Date(at).toISOString();
    const { motion, denied } = eligibility(race!, identity!, at);
    record.motion = motion;
    return denied;
  }

  let denied = gate();
  if (denied) return error(403, 'permission_error', denied);
  const rawByokTeams = options.env.RUNHACK_BYOK_TEAMS?.trim();
  let byokTeams: string[];
  try {
    const configured: unknown = JSON.parse(rawByokTeams || '[]');
    if (!Array.isArray(configured)) throw new Error('Expected an array of team IDs.');
    byokTeams = configured.map((team: unknown) => {
      if (typeof team !== 'string') throw new Error('Expected a team ID.');
      return team.trim();
    }).filter(Boolean);
  } catch {
    return error(503, 'api_error', 'Model proxy BYOK configuration is invalid.');
  }
  const knownTeams = new Set(race.teams.map(team => team.id));
  if ((rawByokTeams && !byokTeams.length) || byokTeams.some(team => !knownTeams.has(team))) {
    return error(503, 'api_error', 'Model proxy BYOK configuration is invalid.');
  }
  const byok = byokTeams.includes(identity.teamId);
  const suppliedKey = request.headers.get('x-runhack-upstream-key');
  if (!byok && suppliedKey !== null) {
    return error(403, 'permission_error', 'This team is not enabled to supply an upstream provider key.');
  }
  if (byok && !suppliedKey) {
    return error(401, 'authentication_error', 'This team must supply its provider key in x-runhack-upstream-key.');
  }
  if (suppliedKey && (/[^!-~]/.test(suppliedKey) || suppliedKey.includes(','))) {
    return error(400, 'invalid_request_error', 'Supply exactly one provider key in x-runhack-upstream-key.');
  }
  let payload: Record<string, unknown> | undefined;
  try {
    const raw = await readBody(request, 2 * 1024 * 1024);
    if (raw === null) return error(413, anthropic ? 'request_too_large' : 'invalid_request_error', 'Request exceeds the 2 MiB limit.');
    payload = object(JSON.parse(raw));
  } catch { /* fall through to the protocol error */ }
  if (!payload) return error(400, 'invalid_request_error', 'Expected a JSON request object.');
  record.model = typeof payload.model === 'string' && !(suppliedKey && payload.model.includes(suppliedKey))
    ? payload.model.slice(0, 160) : null;
  const providerKey = suppliedKey ?? (anthropic ? options.env.ANTHROPIC_API_KEY : options.env.OPENAI_API_KEY);
  if (!providerKey) return error(503, 'api_error', 'The upstream provider is not configured.');
  let url;
  try { url = upstreamUrl(options.env, endpoint); }
  catch { return error(503, 'api_error', 'The upstream provider URL is invalid.'); }
  const headers = new Headers({ 'content-type': 'application/json' });
  if (anthropic) {
    if (new URL(request.url).searchParams.get('beta') === 'true') url.searchParams.set('beta', 'true');
    headers.set('x-api-key', providerKey);
    headers.set('anthropic-version', request.headers.get('anthropic-version') ?? '2023-06-01');
    const beta = request.headers.get('anthropic-beta');
    if (beta) headers.set('anthropic-beta', beta);
  } else headers.set('authorization', `Bearer ${providerKey}`);
  if (endpoint === 'chat/completions' && payload.stream === true) {
    payload.stream_options = { ...object(payload.stream_options), include_usage: true };
  }
  const serialized = JSON.stringify(payload);
  denied = gate();
  if (denied) return error(403, 'permission_error', denied);
  let result: Response;
  try {
    result = await options.fetch(url, {
      method: 'POST', headers, body: serialized, cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]),
    });
  } catch {
    return error(502, 'api_error', 'The upstream provider could not be reached.', request.signal.aborted ? 'cancelled' : 'upstream-error');
  }
  const outgoing = new Headers({ 'cache-control': 'no-store' });
  for (const name of ['content-type', 'retry-after', 'request-id', 'x-request-id']) {
    const value = result.headers.get(name);
    if (value) outgoing.set(name, value);
  }
  const init = { status: result.status, headers: outgoing };
  const outcome = result.ok ? 'complete' : 'upstream-error';
  if (result.body && outgoing.get('content-type')?.includes('text/event-stream')) {
    const reader = result.body.getReader();
    const inspect = sseUsage(readUsage);
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await reader.read();
          if (done) { inspect(); finish(result.status, outcome); controller.close(); }
          else { inspect(value); controller.enqueue(value); }
        } catch (cause) {
          finish(result.status, request.signal.aborted ? 'cancelled' : 'interrupted');
          controller.error(cause);
        }
      },
      cancel(reason) {
        finish(result.status, 'cancelled');
        return reader.cancel(reason);
      },
    }), init);
  }
  try {
    const bytes = result.body ? await result.arrayBuffer() : null;
    if (bytes && result.ok) {
      try { readUsage(JSON.parse(new TextDecoder().decode(bytes))); } catch { /* upstream provided no JSON usage */ }
    }
    finish(result.status, outcome);
    return new Response(bytes, init);
  } catch {
    return error(502, 'api_error', 'The upstream response was interrupted.', request.signal.aborted ? 'cancelled' : 'interrupted');
  }
}
