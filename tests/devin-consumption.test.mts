import assert from 'node:assert/strict';
import test from 'node:test';
import { importDevinConsumption } from '../lib/devin-consumption.ts';
import { createRace, snapshot } from '../lib/race.ts';

test('imports session ACU deltas separately from tokens without double-counting repeated or older polls', async () => {
  const now = Date.UTC(2027, 3, 10, 21);
  const race = createRace('acu', now);
  const env = { DEVIN_API_KEY: 'fixture-devin-key', RUNHACK_DEVIN_ACU_BINDINGS: JSON.stringify([
    { orgId: 'org-test', sessionId: 'devin-a', teamId: 'startup-1' },
    { orgId: 'org-test', sessionId: 'devin-b', teamId: 'startup-1' },
  ]) };
  let nextTotal = 1.5;
  let status = 200;
  const request: typeof fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/api\.devin\.ai\/v3\/organizations\/org-test\/sessions\/devin-[ab]$/);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-devin-key');
    return Response.json({ acus_consumed: nextTotal }, { status });
  };
  assert.deepEqual(await importDevinConsumption(race, env, request), { imported: 2 });
  const baseline = snapshot(race, now);
  assert.deepEqual(baseline.devinAcusByTeam, { 'startup-1': 0 });
  nextTotal = 2.5;
  assert.deepEqual(await importDevinConsumption(race, env, request), { imported: 2 });
  assert.deepEqual(snapshot(race, now).devinAcusByTeam, { 'startup-1': 2 });
  for (const polled of [2.5, 2, 2.5]) {
    nextTotal = polled;
    assert.deepEqual(await importDevinConsumption(race, env, request), { imported: 2 });
    assert.deepEqual(snapshot(race, now).devinAcusByTeam, { 'startup-1': 2 });
  }
  assert.deepEqual(snapshot(race, now).usage, baseline.usage);
  status = 401;
  await assert.rejects(importDevinConsumption(race, env, request), /HTTP 401/);
  assert.deepEqual(snapshot(race, now).devinAcusByTeam, { 'startup-1': 2 });
});
