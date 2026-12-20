import { randomUUID } from 'node:crypto';
import { matchesBearer } from './bearer.ts';
import { object, sseUsage, usageReader } from './model-usage.ts';
import type { ModelUsage } from './model-usage.ts';
import { activeLeg, ingest, modelHarnesses, motionAt } from './race.ts';
import type { Harness, Motion, Race } from './race.ts';

export type ModelEndpoint = 'chat/completions' | 'responses' | 'messages';
interface Binding { token: string; teamId: string; memberId: string; harness?: Harness }
interface ProxyOptions {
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

function binding(headers: Headers, raw: string | undefined) {
  const auth = headers.get('authorization');
  const apiKey = headers.get('x-api-key');
  if (!auth && !apiKey) return;
  const list: unknown = JSON.parse(raw ?? '[]');
  if (!Array.isArray(list)) throw new Error('Invalid model bindings.');
  const matches = (list as Binding[]).filter(item => item && typeof item.token === 'string' &&
    (!auth || matchesBearer(auth, item.token)) && (!apiKey || matchesBearer(`Bearer ${apiKey}`, item.token)));
  if (matches.length !== 1) return;
  const item = matches[0];
  if (typeof item.teamId !== 'string' || typeof item.memberId !== 'string' ||
    (item.harness !== undefined && !modelHarnesses.includes(item.harness))) throw new Error('Invalid model binding.');
  return item;
}

function upstream(env: ProxyOptions['env'], endpoint: ModelEndpoint) {
  const anthropic = endpoint === 'messages';
  const key = anthropic ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY;
  if (!key) return;
  const base = new URL((anthropic ? env.RUNHACK_ANTHROPIC_BASE_URL : env.RUNHACK_OPENAI_BASE_URL) ||
    (anthropic ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1'));
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
    base.username || base.password || base.search || base.hash) throw new Error('Invalid upstream URL.');
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/${endpoint}`;
  return { url: base, key };
}

async function readBody(request: Request) {
  const max = 2 * 1024 * 1024;
  if (Number(request.headers.get('content-length')) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > max) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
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
  let identity: Binding | undefined;
  function finish(status: number, outcome: RequestRecord['outcome']) {
    if (logged) return;
    logged = true;
    if (race && identity && Object.keys(usage).length) {
      ingest(race, {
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
    record.motion = 'Unknown';
    if (at < race!.startsAt || at >= race!.endsAt) return 'The race is not active.';
    const leg = activeLeg(race!, identity!.teamId, at);
    if (leg?.memberId !== identity!.memberId ||
      !race!.members.some(member => member.teamId === identity!.teamId && member.id === identity!.memberId)) {
      return 'The key must belong to the current active runner.';
    }
    record.motion = motionAt(race!, leg, at).status;
    if (record.motion !== 'Moving') return `Fresh eligible motion is required (current state: ${record.motion}).`;
  }

  let denied = gate();
  if (denied) return error(403, 'permission_error', denied);
  let payload: Record<string, unknown> | undefined;
  try {
    const raw = await readBody(request);
    if (raw === null) return error(413, anthropic ? 'request_too_large' : 'invalid_request_error', 'Request exceeds the 2 MiB limit.');
    payload = object(JSON.parse(raw));
  } catch { /* fall through to the protocol error */ }
  if (!payload) return error(400, 'invalid_request_error', 'Expected a JSON request object.');
  record.model = typeof payload.model === 'string' ? payload.model.slice(0, 160) : null;
  let provider;
  try { provider = upstream(options.env, endpoint); }
  catch { return error(503, 'api_error', 'The upstream provider URL is invalid.'); }
  if (!provider) return error(503, 'api_error', 'The upstream provider is not configured.');
  const headers = new Headers({ 'content-type': 'application/json' });
  if (anthropic) {
    if (new URL(request.url).searchParams.get('beta') === 'true') provider.url.searchParams.set('beta', 'true');
    headers.set('x-api-key', provider.key);
    headers.set('anthropic-version', request.headers.get('anthropic-version') ?? '2023-06-01');
    const beta = request.headers.get('anthropic-beta');
    if (beta) headers.set('anthropic-beta', beta);
  } else headers.set('authorization', `Bearer ${provider.key}`);
  if (endpoint === 'chat/completions' && payload.stream === true) {
    payload.stream_options = { ...object(payload.stream_options), include_usage: true };
  }
  const serialized = JSON.stringify(payload);
  denied = gate();
  if (denied) return error(403, 'permission_error', denied);
  let result: Response;
  try {
    result = await options.fetch(provider.url, {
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
