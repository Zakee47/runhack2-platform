import assert from 'node:assert/strict';
import test from 'node:test';
import { browserOrigin } from '../lib/origin.ts';
import { activeLeg, createRace, endLeg, eventKey, ingest, leaderboard, motionAt, openExchange, recordSample, review, startLeg } from '../lib/race.ts';
import type { Activity } from '../lib/race.ts';

const now = Date.UTC(2027, 3, 10, 21);
const team = 'startup-1';
const first = 'startup-1-1';
const second = 'startup-1-2';

test('browser origin uses the request host and HTTPS proxy scheme, not Next internal loopback', () => {
  const fallback = new URL('http://localhost:3112/api/race');
  assert.equal(browserOrigin(new Headers({ host: '127.0.0.1:3112' }), fallback), 'http://127.0.0.1:3112');
  assert.equal(browserOrigin(new Headers({ host: 'preview.example.com', 'x-forwarded-proto': 'https' }), fallback), 'https://preview.example.com');
  assert.equal(browserOrigin(new Headers({ host: 'example.com@other.example.com' }), fallback), 'http://localhost:3112');
});

function start() {
  const race = createRace('test', now);
  openExchange(race, team, '123456', now);
  startLeg(race, team, first, '123456', 'leg-1', now);
  return race;
}

function human(id: string, at: number, memberId = first): Activity {
  return { id, at, teamId: team, memberId, kind: 'human', harness: 'devin' };
}

test('rosters both tracks and uses exclusive, witnessed, expiring relay exchanges', () => {
  const race = start();
  assert.equal(race.teams.filter(item => item.track === 'Startup').length, 20);
  assert.equal(race.teams.filter(item => item.track === 'Indie').length, 20);
  assert.equal(race.members.length, 120);
  assert.throws(() => openExchange(race, team, '222222', now + 1), /tap out/);
  assert.throws(() => endLeg(race, team, second, now + 1), /active runner/);
  endLeg(race, team, first, now + 10);
  assert.equal(activeLeg(race, team, now + 10), undefined);
  assert.throws(() => startLeg(race, team, second, '123456', 'leg-2', now + 11), /exchange-zone/);
  openExchange(race, team, '222222', now + 15);
  assert.throws(() => startLeg(race, team, second, '222222', 'leg-2', now + 300_015), /exchange-zone/);
  openExchange(race, team, '333333', now + 400_000);
  startLeg(race, team, second, '333333', 'leg-2', now + 400_001);
  assert.equal(activeLeg(race, team, now + 400_001)?.memberId, second);
});

test('checks timestamped human events separately from background usage and stale fixes', () => {
  const race = start();
  recordSample(race, team, first, 2.2, now);
  assert.equal(ingest(race, human('walk', now), now), true);
  assert.equal(ingest(race, human('walk', now), now), false);
  ingest(race, human('other', now, second), now);
  ingest(race, { ...human('worker', now, second), kind: 'autonomous' }, now);
  ingest(race, { ...human('tokens', now, second), kind: 'usage', inputTokens: 20 }, now);
  ingest(race, human('stale', now + 16_000), now + 16_000);
  recordSample(race, team, first, 0.8, now + 20_000);
  ingest(race, human('slow', now + 20_000), now + 20_000);
  endLeg(race, team, first, now + 23_000);
  ingest(race, human('delayed', now + 22_000), now + 25_000);
  ingest(race, human('gap', now + 25_000), now + 25_000);
  assert.deepEqual(race.violations.filter(item => item.event.teamId === team).map(item => item.reason),
    ['No active runner', 'Below pace', 'Below pace', 'Motion unverified', 'Not the active runner']);
  assert.throws(() => review(race, eventKey(human('stale', now)), 'confirmed', 'points', now), /Missing motion/);
});

test('flags stops at 30 seconds only with a continuous fresh series', () => {
  const race = start();
  const leg = activeLeg(race, team, now)!;
  for (const seconds of [0, 10, 20, 29, 30]) recordSample(race, team, first, 0, now + seconds * 1000);
  assert.equal(motionAt(race, leg, now + 29_000).stopExceeded, false);
  assert.equal(motionAt(race, leg, now + 30_000).stopExceeded, true);
  assert.equal(motionAt(race, leg, now + 46_000).status, 'Unknown');
  recordSample(race, team, first, 0, now + 46_000);
  assert.equal(motionAt(race, leg, now + 46_000).stopExceeded, false);
});

test('phone filtering rejects imprecise and out-of-order fixes and never uses acceleration as pace', () => {
  const race = start();
  const leg = activeLeg(race, team, now)!;
  const fix = { lat: 37.77, lng: -122.45, speed: 2, accuracy: 5, motion: 0.9 };
  recordSample(race, team, first, { ...fix, at: now }, now);
  recordSample(race, team, first, { ...fix, at: now + 5_000 }, now + 5_000);
  recordSample(race, team, first, { ...fix, at: now + 4_000 }, now + 5_000);
  recordSample(race, team, first, { ...fix, at: now + 10_000, accuracy: 60 }, now + 10_000);
  assert.equal(race.samples.length, 3);
  assert.equal(race.samples[1].metres, 10);
  assert.equal(motionAt(race, leg, now + 10_000).status, 'Unknown');
});

test('keeps proposals out of scores until review, and can reverse or change sanctions', () => {
  const race = start();
  const event = human('other', now, second);
  const row = (at: number) => leaderboard(race, at).find(item => item.id === team)!;
  const before = row(now).score;
  ingest(race, event, now);
  assert.equal(row(now).score, before);
  review(race, eventKey(event), 'confirmed', 'points', now);
  assert.equal(row(now).score, before * 0.95);
  review(race, eventKey(event), 'confirmed', 'time', now + 1);
  recordSample(race, team, first, 2, now + 1000);
  recordSample(race, team, first, 2, now + 6000);
  assert.equal(row(now + 6000).metres - row(now + 6000).scoredMetres, 10);
  review(race, eventKey(event), 'dismissed', 'time', now + 6000);
  assert.equal(row(now + 6000).metres, row(now + 6000).scoredMetres);
});
