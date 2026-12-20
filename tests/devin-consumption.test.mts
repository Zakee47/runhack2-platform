import assert from 'node:assert/strict';
import test from 'node:test';
import { importDevinConsumption } from '../lib/devin-consumption.ts';
import { createRace, snapshot } from '../lib/race.ts';

test('imports Enterprise session ACUs separately from tokens and replaces totals on repeat polls', async () => {
  const now = Date.UTC(2027, 3, 10, 21);
  const race = createRace('acu', now);
  const env = { DEVIN_API_KEY: 'fixture-devin-key', RUNHACK_DEVIN_ACU_BINDINGS: JSON.stringify([
    { orgId: 'org-test', sessionId: 'devin-a', teamId: 'startup-1' },
    { orgId: 'org-test', sessionId: 'devin-b', teamId: 'startup-1' },
  ]) };
  let nextTotal = 1.5;
  let status = 200;
  const request: typeof fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/api\.devin\.ai\/v3\/organizations\/org-test\/consumption\/daily\/sessions\/devin-[ab]$/);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-devin-key');
    return Response.json({ total_acus: nextTotal, consumption_by_date: [] }, { status });
  };
  assert.deepEqual(await importDevinConsumption(race, env, request), { imported: 2 });
  const baseline = snapshot(race, now);
  assert.deepEqual(baseline.devinAcusByTeam, { 'startup-1': 3 });
  nextTotal = 2.5;
  assert.deepEqual(await importDevinConsumption(race, env, request), { imported: 2 });
  assert.deepEqual(snapshot(race, now).devinAcusByTeam, { 'startup-1': 5 });
  assert.deepEqual(snapshot(race, now).usage, baseline.usage);
  status = 401;
  await assert.rejects(importDevinConsumption(race, env, request), /HTTP 401/);
  assert.deepEqual(snapshot(race, now).devinAcusByTeam, { 'startup-1': 5 });
});
