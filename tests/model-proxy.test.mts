import assert from 'node:assert/strict';
import test from 'node:test';
import { proxyModel } from '../lib/model-proxy.ts';
import type { ModelEndpoint } from '../lib/model-proxy.ts';
import { createRace, FRESH_MS, openExchange, recordSample, snapshot, startLeg } from '../lib/race.ts';

const at = Date.UTC(2027, 3, 10, 21);
const teamId = 'startup-1';
const memberId = 'startup-1-1';
const key = 'synthetic-runner-key-123456789';
const teammate = 'synthetic-teammate-key-123456789';

function setup(response: () => Response = () => Response.json({ usage: { prompt_tokens: 7, completion_tokens: 2 } })) {
  const race = createRace('test', at);
  let now = at;
  const calls: { url: string; init: RequestInit }[] = [];
  const records: unknown[] = [];
  const options = {
    race: () => race,
    now: () => now,
    env: {
      OPENAI_API_KEY: 'fake-openai-upstream',
      ANTHROPIC_API_KEY: 'fake-anthropic-upstream',
      RUNHACK_OPENAI_BASE_URL: 'http://127.0.0.1:3168/v1/',
      RUNHACK_MODEL_BINDINGS: JSON.stringify([
        { teamId, memberId, token: key },
        { teamId, memberId: 'startup-1-2', token: teammate, harness: 't3' },
      ]),
    },
    fetch: (async (url, init) => { calls.push({ url: String(url), init: init! }); return response(); }) as typeof fetch,
    log: (record: unknown) => records.push(record),
  };
  const start = () => {
    openExchange(race, teamId, '123456', now);
    startLeg(race, teamId, memberId, '123456', 'leg-1', now);
  };
  const gap = (amount: number) => { now += amount; };
  const sample = (speed: number) => recordSample(race, teamId, memberId, speed, now);
  function submit(endpoint: ModelEndpoint, headers: HeadersInit = { authorization: `Bearer ${key}` }, body: object = { model: 'model-test' }) {
    const query = endpoint === 'messages' ? '?beta=true&not-forwarded=private' : '';
    return proxyModel(new Request(`http://localhost/v1/${endpoint}${query}`, { method: 'POST', headers, body: JSON.stringify(body) }), endpoint, options);
  }
  return { calls, records, race, options, start, gap, sample, submit };
}

test('rejects missing keys, inactive runners, and missing, stale or ineligible motion before forwarding', async () => {
  const { start, sample, gap, submit, calls, records } = setup();
  const unauthenticated = await submit('messages', { 'x-api-key': 'wrong' });
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(await unauthenticated.json(), { type: 'error', error: { type: 'authentication_error', message: 'A valid Run Hack team key is required.' } });
  const incompatible = await submit('chat/completions', { authorization: `Bearer ${key}`, 'x-api-key': teammate });
  assert.equal(incompatible.status, 401);
  assert.equal((await incompatible.json()).error.param, null);
  assert.equal((await submit('responses')).status, 403);
  start();
  assert.match((await (await submit('responses')).json()).error.message, /Unknown/);
  sample(0);
  assert.match((await (await submit('responses')).json()).error.message, /Stationary/);
  gap(1);
  sample(1);
  assert.match((await (await submit('responses')).json()).error.message, /Below pace/);
  gap(1);
  sample(3);
  assert.equal((await submit('responses', { authorization: `Bearer ${teammate}` })).status, 403);
  gap(FRESH_MS + 1);
  assert.match((await (await submit('responses')).json()).error.message, /Unknown/);
  assert.equal(calls.length, 0);
  assert.equal(records.length, 8);
});

test('rechecks motion after reading the request and rejects an ended race', async () => {
  const { start, sample, gap, submit, calls, race, options } = setup();
  start();
  sample(3);
  const body = new ReadableStream({ pull(controller) {
    gap(FRESH_MS + 1);
    controller.enqueue(new TextEncoder().encode('{"model":"slow-upload"}'));
    controller.close();
  } });
  const request = new Request('http://localhost/v1/responses', {
    method: 'POST', headers: { authorization: `Bearer ${key}` }, body, duplex: 'half',
  } as RequestInit);
  assert.equal((await proxyModel(request, 'responses', options)).status, 403);
  assert.equal(calls.length, 0);
  race.endsAt = at;
  assert.match((await (await submit('responses')).json()).error.message, /not active/);
});

test('forwards safe provider headers and records tokens without keeping prompts or client credentials', async () => {
  const { start, sample, submit, calls, race, records } = setup();
  start();
  sample(3);
  const result = await submit('chat/completions', {
    authorization: `Bearer ${key}`, 'x-runhack-harness': 'factory', 'user-agent': 'codex_cli_rs', 'openai-organization': 'ignore',
  }, { model: 'gpt-test', messages: [{ role: 'user', content: 'never log this' }] });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).usage.prompt_tokens, 7);
  assert.equal(calls[0].url, 'http://127.0.0.1:3168/v1/chat/completions');
  assert.deepEqual(Object.fromEntries(calls[0].init.headers as Headers), { authorization: 'Bearer fake-openai-upstream', 'content-type': 'application/json' });
  assert.match(String(calls[0].init.body), /never log this/);
  assert.equal(calls[0].init.redirect, 'error');
  const record = records[0] as Record<string, unknown>;
  assert.deepEqual({ ...record, requestId: undefined }, {
    requestId: undefined, endpoint: 'chat/completions', utc: new Date(at).toISOString(), harness: 'factory', teamId,
    runnerId: memberId, motion: 'Moving', model: 'gpt-test', status: 200, outcome: 'complete', inputTokens: 7, outputTokens: 2,
  });
  assert.deepEqual(snapshot(race, at).usage.byTeam[teamId], { events: 1, input: 7, output: 2 });
  assert.equal(race.violations.some(item => item.event.teamId === teamId), false);
});

test('passes through Anthropic upstream errors without leaking request credentials or counting usage', async () => {
  const failure = { type: 'error', error: { type: 'authentication_error', message: 'Fixture upstream auth failure' } };
  const { start, sample, submit, calls, records } = setup(() => Response.json(failure, { status: 401, headers: { 'request-id': 'fixture' } }));
  start();
  sample(3);
  const result = await submit('messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'some-beta', 'user-agent': 'claude-cli/2' });
  assert.equal(result.status, 401);
  assert.equal(result.headers.get('request-id'), 'fixture');
  assert.deepEqual(await result.json(), failure);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages?beta=true');
  assert.deepEqual(Object.fromEntries(calls[0].init.headers as Headers), {
    'x-api-key': 'fake-anthropic-upstream', 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'some-beta',
  });
  const record = records[0] as { outcome: string; harness: string };
  assert.equal(record.outcome, 'upstream-error');
  assert.equal(record.harness, 'claude-code');
});

test('requires team opt-in and a separate provider key without bypassing the runner and motion gate', async () => {
  const { start, sample, gap, submit, calls, options } = setup();
  const upstream = { 'x-runhack-upstream-key': 'fixture-provider-key' };
  const headers = { ...upstream, authorization: `Bearer ${key}` };
  assert.equal((await submit('responses', upstream)).status, 401);
  start();
  assert.equal((await submit('responses', headers)).status, 403);
  sample(3);
  assert.equal((await submit('responses', headers)).status, 403);
  const env: Record<string, string | undefined> = options.env;
  env.RUNHACK_BYOK_TEAMS = JSON.stringify(['startup-2']);
  assert.equal((await submit('responses', headers)).status, 403);
  env.RUNHACK_BYOK_TEAMS = JSON.stringify([teamId]);
  const missing = await submit('responses');
  assert.equal(missing.status, 401);
  assert.match((await missing.json()).error.message, /must supply.*x-runhack-upstream-key/);
  assert.equal((await submit('responses', { ...headers, 'x-runhack-upstream-key': ' ' })).status, 401);
  assert.equal((await submit('responses', { ...headers, 'x-runhack-upstream-key': 'first, second' })).status, 400);
  assert.equal((await submit('responses', { ...headers, authorization: `Bearer ${teammate}` })).status, 403);
  gap(FRESH_MS + 1);
  assert.equal((await submit('responses', headers)).status, 403);
  assert.equal(calls.length, 0);
});

test('uses a per-request team provider key only for upstream auth and preserves usage accounting', async () => {
  const { start, sample, submit, calls, records, race, options } = setup();
  const env: Record<string, string | undefined> = options.env;
  env.RUNHACK_BYOK_TEAMS = JSON.stringify([teamId]);
  delete env.OPENAI_API_KEY;
  start();
  sample(3);
  const openAI = 'fixture-openai-team-key';
  const anthropic = 'fixture-anthropic-team-key';
  const result = await submit('responses', { authorization: `Bearer ${key}`, 'x-runhack-upstream-key': openAI });
  assert.equal(result.status, 200);
  const other = await submit('messages', { 'x-api-key': key, 'x-runhack-upstream-key': anthropic },
    { model: `accidentally-copied-${anthropic}` });
  assert.equal(other.status, 200);
  assert.deepEqual(Object.fromEntries(new Headers(calls[0].init.headers)), {
    authorization: `Bearer ${openAI}`, 'content-type': 'application/json',
  });
  assert.deepEqual(Object.fromEntries(new Headers(calls[1].init.headers)), {
    'x-api-key': anthropic, 'content-type': 'application/json', 'anthropic-version': '2023-06-01',
  });
  assert.equal((records[1] as { model: string | null }).model, null);
  assert.deepEqual(snapshot(race, at).usage.byTeam[teamId], { events: 2, input: 14, output: 4 });
  assert.doesNotMatch(JSON.stringify({ records, activities: race.activities }), /fixture-(openai|anthropic)-team-key/);
});

test('normalizes BYOK team IDs and rejects invalid configuration before using organizer credentials', async () => {
  const { start, sample, submit, calls, options } = setup();
  const env: Record<string, string | undefined> = options.env;
  start();
  sample(3);
  env.RUNHACK_BYOK_TEAMS = JSON.stringify(['indie-2', ' ', ` ${teamId} \t`, '']);
  const optedIn = await submit('responses');
  assert.equal(optedIn.status, 401);
  assert.match((await optedIn.json()).error.message, /must supply.*x-runhack-upstream-key/);
  for (const invalid of [
    JSON.stringify(['indie-2', 'missing-team']), JSON.stringify([1]), 'startup-1, indie-2',
    JSON.stringify([' ', '']), '[]', ' , ',
  ]) {
    env.RUNHACK_BYOK_TEAMS = invalid;
    const result = await submit('responses');
    assert.equal(result.status, 503);
    assert.equal((await result.json()).error.message, 'Model proxy BYOK configuration is invalid.');
  }
  assert.equal(calls.length, 0);
  env.RUNHACK_BYOK_TEAMS = ' \t ';
  assert.equal((await submit('responses')).status, 200);
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), 'Bearer fake-openai-upstream');
});

test('streams bytes unchanged and accumulates final usage from all three SSE formats', async () => {
  const cases = [
    ['chat/completions', 'data: {"usage":null}\r\n\r\ndata: {"usage":{"prompt_tokens":5,"completion_tokens":3}}\r\n\r\ndata: [DONE]\r\n\r\n'],
    ['responses', 'event: response.completed\ndata: {"response":\ndata: {"usage":{"input_tokens":5,"output_tokens":3}}}\n\n'],
    ['messages', 'data: {"message":{"usage":{"input_tokens":5,"output_tokens":1}}}\n\ndata: {"usage":{"output_tokens":3}}\n\n'],
  ] as const;
  for (const [endpoint, stream] of cases) {
    const { start, sample, submit, calls, records, race } = setup(() => new Response(new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(stream)) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } }));
    start();
    sample(3);
    const result = await submit(endpoint, undefined, { model: 'fixture', stream: true });
    assert.equal(records.length, 0);
    assert.equal(await result.text(), stream);
    assert.equal(records.length, 1);
    assert.deepEqual(snapshot(race, at).usage.byTeam[teamId], { events: 1, input: 5, output: 3 });
    if (endpoint === 'chat/completions') assert.equal(JSON.parse(String(calls[0].init.body)).stream_options.include_usage, true);
  }
});

test('includes Anthropic cache reads and writes in JSON and cumulative SSE input totals', async () => {
  const counters = { input_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 6, output_tokens: 1 };
  const stream = [
    { type: 'message_start', message: { usage: counters } },
    { type: 'message_delta', usage: { input_tokens: 3, cache_read_input_tokens: null, output_tokens: 4 } },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  for (const streaming of [false, true]) {
    const { start, sample, submit, records, race } = setup(() => streaming
      ? new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
      : Response.json({ usage: { ...counters, output_tokens: 4 } }));
    start();
    sample(3);
    const result = await submit('messages', undefined, { model: 'fixture', stream: streaming });
    assert.equal(result.status, 200);
    await result.text();
    const input = streaming ? 19 : 18;
    const record = records[0] as { inputTokens: number; outputTokens: number };
    assert.equal(record.inputTokens, input);
    assert.equal(record.outputTokens, 4);
    assert.deepEqual(snapshot(race, at).usage.byTeam[teamId], { events: 1, input, output: 4 });
  }
});

test('cancels the upstream stream and does not manufacture missing usage', async () => {
  let cancelled = false;
  const { start, sample, submit, records, race } = setup(() => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  start();
  sample(3);
  const result = await submit('responses');
  await result.body!.cancel();
  assert.equal(cancelled, true);
  assert.equal((records[0] as { outcome: string }).outcome, 'cancelled');
  assert.equal(snapshot(race, at).usage.byTeam[teamId], undefined);
});
