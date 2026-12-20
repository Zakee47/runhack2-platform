import assert from 'node:assert/strict';
import test from 'node:test';
import { relayDevinPrompt } from '../lib/devin-relay.ts';
import { createRace, FRESH_MS, openExchange, recordSample, startLeg } from '../lib/race.ts';

const at = Date.UTC(2027, 3, 10, 21);
const teamId = 'startup-1';
const memberId = 'startup-1-1';
const token = 'fixture-team-key-123456789';

function setup(envOverrides: Record<string, string | undefined> = {}) {
  const race = createRace('relay', at);
  let now = at;
  let upstreamStatus = 200;
  const calls: { url: string; init?: RequestInit }[] = [];
  type Record = Parameters<Parameters<typeof relayDevinPrompt>[1]['log']>[0];
  const records: Record[] = [];
  const options = {
    race: () => race,
    now: () => now,
    env: {
      RUNHACK_DEVIN_API_KEY: 'fixture-service-user-key',
      RUNHACK_MODEL_BINDINGS: JSON.stringify([
        { teamId, memberId, token },
        { teamId, memberId: 'startup-1-2', token: 'other-runner-key-123456789' },
      ]),
      RUNHACK_DEVIN_RELAY_BINDINGS: JSON.stringify([
        { teamId, orgId: 'org-test', sessionId: 'devin-team-one' },
        { teamId: 'startup-2', orgId: 'org-test', sessionId: 'devin-team-two' },
      ]),
      ...envOverrides,
    },
    fetch: (async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json({ detail: 'private upstream details' }, { status: upstreamStatus });
    }) as typeof fetch,
    log: (record: Record) => records.push(record),
  };
  function send(headers: HeadersInit = { 'x-api-key': token }, body: BodyInit = JSON.stringify({ prompt: 'Test prompt' })) {
    return relayDevinPrompt(new Request('http://localhost/api/devin/relay', {
      method: 'POST', headers, body, duplex: 'half',
    } as RequestInit), options);
  }
  function start() {
    openExchange(race, teamId, '123456', now);
    startLeg(race, teamId, memberId, '123456', 'leg-1', now);
  }
  return {
    send, start, calls, records,
    sample: (speed: number) => recordSample(race, teamId, memberId, speed, now),
    advance: (ms: number) => { now += ms; },
    setStatus: (status: number) => { upstreamStatus = status; },
  };
}

test('requires a team key, the active runner, and fresh eligible motion before relaying', async () => {
  const { send, start, sample, advance, calls } = setup();
  assert.equal((await send({})).status, 401);
  assert.equal((await send()).status, 403);
  start();
  sample(0);
  assert.match((await (await send()).json()).error, /Stationary/);
  advance(1);
  sample(3);
  assert.match((await (await send({ authorization: 'Bearer other-runner-key-123456789' })).json()).error, /active runner/);
  const body = new ReadableStream({ pull(controller) {
    advance(FRESH_MS + 1);
    controller.enqueue(new TextEncoder().encode('{"prompt":"Slow upload"}'));
    controller.close();
  } });
  assert.match((await (await send(undefined, body)).json()).error, /Unknown/);
  assert.equal(calls.length, 0);
});

test('does not relay prompts to an ACU-only session', async () => {
  const { send, start, sample, calls } = setup({
    RUNHACK_DEVIN_RELAY_BINDINGS: undefined,
    RUNHACK_DEVIN_ACU_BINDINGS: JSON.stringify([{ teamId, orgId: 'org-test', sessionId: 'devin-monitor-only' }]),
  });
  start();
  sample(3);
  const response = await send();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'The team needs exactly one configured Devin relay session.' });
  assert.equal(calls.length, 0);
});

test('relays only the prompt to the bound Devin session and logs attribution without secrets', async () => {
  const { send, start, sample, calls, records, setStatus } = setup();
  start();
  sample(3);
  assert.equal((await send(undefined, '{"prompt":" "}')).status, 400);
  const response = await send({ authorization: `Bearer ${token}` }, JSON.stringify({
    prompt: 'Private runner prompt', teamId: 'startup-2', sessionId: 'devin-team-two', message_as_user_id: 'spoofed',
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { accepted: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.devin.ai/v3/organizations/org-test/sessions/devin-team-one/messages');
  assert.equal(calls[0].init?.method, 'POST');
  assert.equal(new Headers(calls[0].init?.headers).get('authorization'), 'Bearer fixture-service-user-key');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { message: 'Private runner prompt' });
  const { requestId, ...record } = records.at(-1)!;
  assert.equal(typeof requestId, 'string');
  assert.deepEqual(record, { harness: 'devin', teamId, runnerId: memberId, utc: new Date(at).toISOString(),
    motion: 'Moving', status: 200, upstreamStatus: 200 });
  setStatus(410);
  const rejected = await send();
  assert.equal(rejected.status, 502);
  assert.deepEqual(await rejected.json(), { error: 'Devin did not accept the message.' });
  assert.equal(records.at(-1)?.upstreamStatus, 410);
  assert.doesNotMatch(JSON.stringify(records), /Private runner prompt|fixture-service-user-key|fixture-team-key/);
});
