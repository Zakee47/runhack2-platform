import assert from 'node:assert/strict';
import test from 'node:test';
import { browserOrigin } from '../lib/origin.ts';
import { recordChipRead, setTrackingMode, simulateChipLap } from '../lib/laps.ts';
import { activeLeg, createRace, endLeg, eventKey, ingest, leaderboard, motionAt, openExchange, recordSample, review, startLeg } from '../lib/race.ts';
import type { Activity } from '../lib/race.ts';
import { recordStravaSync, simulateStravaLeg, snapshot } from '../lib/race.ts';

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

const lapMs = 60_000;
function phoneLap(race: ReturnType<typeof start>, at: number) {
  const [finish, ...middle] = race.timing.gates;
  [finish, ...middle, finish].forEach((gate, index) => {
    const timestamp = at + index * lapMs / race.timing.gates.length;
    recordSample(race, team, first, { ...gate, at: timestamp, accuracy: 5 }, timestamp);
  });
}

const enrollment = { readerId: 'finish', tags: new Map([['chip-a', first], ['chip-b', second]]) };
function crossing(race: ReturnType<typeof start>, at: number, tagId = 'chip-a', readerId = 'finish') {
  return recordChipRead(race, { readerId, tagId, at }, enrollment, at);
}

test('credits an ordered phone lap only and does not carry a partial lap through handoff', () => {
  const race = start();
  phoneLap(race, now);
  const finish = race.timing.gates[0];
  const next = race.timing.gates[1];
  recordSample(race, team, first, { ...next, at: now + 75_000, accuracy: 5 }, now + 75_000);
  endLeg(race, team, first, now + 80_000);
  openExchange(race, team, '654321', now + 81_000);
  startLeg(race, team, second, '654321', 'leg-2', now + 81_000);
  recordSample(race, team, second, { ...finish, at: now + 130_000, accuracy: 5 }, now + 130_000);
  const row = leaderboard(race, now + 130_000).find(entry => entry.id === team)!;
  assert.equal(row.metres, 6200);
  assert.deepEqual(row.laps.map(lap => [lap.source, lap.legId]), [['phone', 'leg-1']]);
});

test('starts the phone lap clock on finish-zone entry, not on later fixes inside it', () => {
  const race = start();
  for (const [gate, offset, accuracy = 5] of [
    [0, 0], [1, 4000, 30], [0, 8000], [1, 20_000], [2, 32_000], [3, 44_000], [0, 52_000], [0, 60_000],
    [1, 72_000], [2, 84_000], [3, 96_000], [0, 104_000],
  ]) {
    const at = now + offset;
    recordSample(race, team, first, { ...race.timing.gates[gate], at, accuracy }, at);
  }
  assert.deepEqual(race.timing.laps.map(lap => [lap.startedAt - now, lap.at - now]), [[0, 52_000], [52_000, 104_000]]);
});

test('rejects missing, inaccurate and out-of-order phone gates', () => {
  const race = start();
  const { gates } = race.timing;
  [0, 2, 1, 3, 0, 1, 2, 3, 0].forEach((gate, i) => {
    const at = now + i * 15_000;
    recordSample(race, team, first, { ...gates[gate], at, accuracy: i === 6 ? 30 : 5 }, at);
  });
  assert.equal(race.timing.laps.length, 0);
});

test('RFID only counts debounced reads for the active tag inside the leg and timing period', () => {
  const race = start();
  setTrackingMode(race.timing, 'rfid', now);
  assert.throws(() => crossing(race, now, 'unknown'), /Unknown chip tag/);
  assert.throws(() => crossing(race, now, 'chip-a', 'wrong'), /Unknown finish reader/);
  assert.equal(crossing(race, now, 'chip-b'), 'ignored');
  assert.equal(crossing(race, now), 'armed');
  assert.equal(crossing(race, now + 3_000), 'ignored');
  assert.equal(crossing(race, now + lapMs), 'lap');
  assert.equal(crossing(race, now + lapMs), 'ignored');
  assert.equal(crossing(race, now + lapMs - 1), 'ignored');
  endLeg(race, team, first, now + 90_000);
  assert.equal(crossing(race, now + 2 * lapMs), 'ignored');
  const row = leaderboard(race, now + 2 * lapMs).find(entry => entry.id === team)!;
  assert.deepEqual(row.laps.map(lap => lap.source), ['rfid']);
});

test('hybrid counts RFID only, matches close phone laps, and flags either unmatched source', () => {
  const race = start();
  setTrackingMode(race.timing, 'hybrid', now);
  phoneLap(race, now);
  crossing(race, now);
  crossing(race, now + lapMs + 1000);
  crossing(race, now + 2 * lapMs);
  phoneLap(race, now + 2 * lapMs);
  const view = snapshot(race, now + 4 * lapMs);
  assert.deepEqual(view.lapDisagreements.map(lap => lap.source), ['rfid', 'phone']);
  assert.equal(view.teams.find(entry => entry.id === team)!.metres, 6600);
  setTrackingMode(race.timing, 'phone-only', now + 4 * lapMs);
  assert.equal(crossing(race, now + 5 * lapMs), 'ignored');
  assert.equal(snapshot(race, now + 5 * lapMs).teams.find(entry => entry.id === team)!.metres, 6600);
});

test('a configured 200 m course counts 40-second laps from both sources', () => {
  const race = start();
  race.timing.metres = 200;
  setTrackingMode(race.timing, 'hybrid', now);
  assert.equal(crossing(race, now), 'armed');
  for (let i = 0; i <= 8; i++) {
    const at = now + i * 10_000;
    const gate = race.timing.gates[i % 4];
    recordSample(race, team, first, { ...gate, at, accuracy: 5 }, at);
    if (i && i % 4 === 0) crossing(race, at);
  }
  assert.equal(race.timing.laps.filter(lap => lap.source === 'phone').length, 2);
  assert.equal(race.timing.laps.filter(lap => lap.source === 'rfid').length, 2);
  assert.equal(leaderboard(race, now + 80_000).find(entry => entry.id === team)!.metres, 6200);
});

test('demo chip reads obey the minimum lap time and reset progress at mode changes', () => {
  const race = start();
  setTrackingMode(race.timing, 'hybrid', now);
  assert.equal(simulateChipLap(race, team, now), 'armed');
  assert.throws(() => simulateChipLap(race, team, now + 10_000), /minimum lap time/);
  assert.equal(simulateChipLap(race, team, now + lapMs), 'lap');
  assert.equal(race.timing.laps[0].simulated, true);
  setTrackingMode(race.timing, 'rfid', now + 2 * lapMs);
  assert.equal(crossing(race, now + 2 * lapMs - 1), 'ignored');
  assert.equal(crossing(race, now + 2 * lapMs), 'armed');
});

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
  assert.throws(() => startLeg(race, team, second, '123456', 'leg-2', now + 11), /handoff-zone/);
  openExchange(race, team, '222222', now + 15);
  assert.throws(() => startLeg(race, team, second, '222222', 'leg-2', now + 300_015), /handoff-zone/);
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
  assert.deepEqual(race.violations.filter(item => item.event.teamId === team).map(item => item.applied),
    ['time', undefined, undefined, undefined, 'time']);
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

test('automatic time and reviewed points are reversible and do not stack on one incident', () => {
  const race = start();
  const event = human('other', now, second);
  const row = (at: number) => leaderboard(race, at).find(item => item.id === team)!;
  ingest(race, event, now);
  phoneLap(race, now);
  const pending = row(now + lapMs);
  assert.equal(pending.deduction, 0);
  assert.equal(pending.metres - pending.scoredMetres, 400);
  assert.equal(pending.confirmed, 0);
  review(race, eventKey(event), 'confirmed', 'time', now + lapMs);
  assert.equal(race.violations[0].appliedAt, now);
  review(race, eventKey(event), 'confirmed', 'points', now + lapMs);
  assert.equal(row(now + lapMs).score, pending.metres / 1000 * pending.projectScore * 0.95);
  assert.equal(row(now + lapMs).metres, row(now + lapMs).scoredMetres);
  review(race, eventKey(event), 'confirmed', 'time', now + lapMs + 1000);
  phoneLap(race, now + lapMs + 1000);
  const nextFinish = now + 2 * lapMs + 1000;
  assert.equal(row(nextFinish).metres - row(nextFinish).scoredMetres, 400);
  review(race, eventKey(event), 'dismissed', 'time', nextFinish);
  assert.equal(row(nextFinish).metres, row(nextFinish).scoredMetres);
});

test('stationary prompts immediately start a time penalty; retries cannot extend a dismissed penalty', () => {
  const race = start();
  recordSample(race, team, first, 0, now);
  const event = human('stationary', now);
  const receivedAt = now + 2000;
  ingest(race, event, receivedAt);
  assert.equal(race.violations[0].reason, 'Stationary');
  assert.equal(race.violations[0].decision, 'pending');
  assert.equal(race.violations[0].applied, 'time');
  assert.equal(race.violations[0].appliedAt, receivedAt);
  review(race, eventKey(event), 'dismissed', 'time', receivedAt);
  assert.equal(ingest(race, event, receivedAt + 1000), false);
  phoneLap(race, now + 5000);
  const row = leaderboard(race, now + 5000 + lapMs).find(item => item.id === team)!;
  assert.equal(row.metres, row.scoredMetres);
});

test('a snapshot-generated demo prompt remains reviewable without affecting an actual lap', () => {
  const race = createRace('demo-timing', now);
  const teamId = 'startup-5';
  const memberId = 'startup-5-1';
  const [finish, ...middle] = race.timing.gates;
  [finish, ...middle, finish].forEach((gate, index) => {
    const at = now + 85_000 + index * 15_000;
    if (index === 2) snapshot(race, now + 105_000);
    recordSample(race, teamId, memberId, { ...gate, at, accuracy: 5 }, at);
  });
  const view = snapshot(race, now + 145_000);
  const row = view.teams.find(item => item.id === teamId)!;
  const incident = view.violations.find(item => item.event.id === 'sim-3');
  assert.equal(incident?.event.teamId, teamId);
  assert.equal(incident?.reason, 'Not the active runner');
  assert.equal(incident?.decision, 'pending');
  assert.equal(row.laps.length, 1);
  assert.equal(row.scoredMetres, row.metres);
  assert.equal(incident?.applied, undefined);
});

test('late incidents stay reviewable without starting a time penalty after the race', () => {
  const race = start();
  const event = human('late', race.endsAt - 1, second);
  ingest(race, event, race.endsAt);
  assert.equal(race.violations[0].applied, undefined);
  assert.throws(() => review(race, eventKey(event), 'confirmed', 'time', race.endsAt), /race has ended/);
  review(race, eventKey(event), 'confirmed', 'points', race.endsAt);
  assert.equal(leaderboard(race, race.endsAt).find(item => item.id === team)!.deduction, 0.05);
});

test('withholds a lap spanning a whole time penalty, but scores laps that only touch its boundaries', () => {
  const race = start();
  setTrackingMode(race.timing, 'rfid', now);
  const appliedAt = now + 120_000;
  const event = human('time-overlap', now, second);
  ingest(race, event, appliedAt);
  for (const at of [now, now + 60_000, now + 300_000, now + 360_000]) crossing(race, at);
  const row = leaderboard(race, now + 360_000).find(entry => entry.id === team)!;
  assert.equal(row.laps.length, 3);
  assert.equal(row.metres - row.scoredMetres, 400);

  const boundary = start();
  setTrackingMode(boundary.timing, 'rfid', now);
  ingest(boundary, event, appliedAt);
  for (const at of [now, appliedAt, appliedAt + 120_000, appliedAt + 180_000]) crossing(boundary, at);
  const boundaryRow = leaderboard(boundary, appliedAt + 180_000).find(entry => entry.id === team)!;
  assert.equal(boundaryRow.metres - boundaryRow.scoredMetres, 400);
});

test('credits the next phone lap after the runner waits out a time penalty inside the finish zone', () => {
  const race = start();
  const event = human('finish-zone-hold', now, second);
  const appliedAt = now + 10_000;
  ingest(race, event, appliedAt);
  phoneLap(race, now);
  const holdEnds = appliedAt + 120_000;
  recordSample(race, team, first, { ...race.timing.gates[0], at: holdEnds - 5000, accuracy: 5 }, holdEnds - 5000);
  phoneLap(race, holdEnds);
  const row = leaderboard(race, holdEnds + lapMs).find(entry => entry.id === team)!;
  assert.equal(row.laps.length, 2);
  assert.equal(row.metres - row.scoredMetres, 400);
});

test('matches a simulated Strava activity to a completed leg without affecting score or penalties', () => {
  const race = start();
  phoneLap(race, now);
  endLeg(race, team, first, now + lapMs + 1000);
  const at = now + lapMs + 2000;
  const before = snapshot(race, at);
  const row = (value: typeof before) => value.teams.find(item => item.id === team)!;
  const sync = simulateStravaLeg(race, team, first, at, { distanceMetres: 399 });
  assert.equal(sync.legId, 'leg-1');
  assert.equal(simulateStravaLeg(race, team, first, at + 1, { distanceMetres: 200 }), sync);
  const after = snapshot(race, at + 1);
  assert.equal(row(after).completedLegs, 1);
  assert.equal(row(after).stravaMetres, row(before).stravaMetres + 399);
  assert.equal(row(after).stravaLegs, row(before).stravaLegs + 1);
  assert.equal(row(after).stravaDelta, -1);
  assert.equal(after.stravaSyncs[0].relayMetres, 400);
  for (const key of ['metres', 'scoredMetres', 'score', 'confirmed'] as const) {
    assert.equal(row(after)[key], row(before)[key]);
  }
  assert.equal(after.violations.length, 3);
});

test('keeps unmatched demo activities separate and never exposes webhook data in the demo snapshot', () => {
  const race = createRace('test', now);
  const teamId = 'indie-4';
  const memberId = 'indie-4-2';
  const view = () => snapshot(race, now);
  const standing = () => view().teams.find(item => item.id === teamId)!;
  assert.equal(standing().stravaLegs, 0);
  assert.equal(standing().stravaMetres, 0);
  const demo = simulateStravaLeg(race, teamId, memberId, now);
  assert.equal(demo.distanceMetres, 1180);
  assert.equal(demo.legId, undefined);
  assert.equal(standing().stravaDelta, null);
  const payload = { teamId, memberId, source: 'webhook' as const, activityId: '123', distanceMetres: 400, movingTimeSec: 180, syncedAt: now };
  const real = recordStravaSync(race, payload);
  assert.equal(recordStravaSync(race, { ...payload, distanceMetres: 500 }), real);
  assert.equal(standing().stravaMetres, demo.distanceMetres);
  assert.ok(!view().stravaSyncs.some(sync => sync.activityId === real.activityId));
  assert.throws(() => recordStravaSync(race, { ...payload, memberId: first }), /not on this team/);
  assert.throws(() => recordStravaSync(race, { ...payload, activityId: '456', distanceMetres: -1 }), /Invalid Strava distance/);
  assert.throws(() => simulateStravaLeg(race, teamId, memberId, now, { legId: 'seed-indie-4' }), /completed leg/);
});

test('syncs the latest unsynced completed leg before falling back to the latest leg', () => {
  const race = start();
  endLeg(race, team, first, now + 10_000);
  openExchange(race, team, '654321', now + 20_000);
  startLeg(race, team, first, '654321', 'leg-2', now + 20_000);
  endLeg(race, team, first, now + 30_000);

  const latest = simulateStravaLeg(race, team, first, now + 31_000);
  const earlier = simulateStravaLeg(race, team, first, now + 32_000);
  assert.equal(latest.legId, 'leg-2');
  assert.equal(earlier.legId, 'leg-1');
  assert.notEqual(latest.activityId, earlier.activityId);
  assert.equal(simulateStravaLeg(race, team, first, now + 33_000), latest);
  assert.equal(simulateStravaLeg(race, team, first, now + 34_000, { legId: 'leg-1' }), earlier);
});

test('matches an untapped final leg at the cutoff and uses the cutoff for its moving time', () => {
  const race = start();
  const before = snapshot(race, race.endsAt - 1).teams.find(item => item.id === team)!;
  assert.equal(before.completedLegs, 0);
  assert.throws(() => simulateStravaLeg(race, team, first, race.endsAt - 1, { legId: 'leg-1' }), /completed leg/);

  const sync = simulateStravaLeg(race, team, first, race.endsAt);
  assert.equal(sync.legId, 'leg-1');
  assert.equal(sync.movingTimeSec, (race.endsAt - now) / 1000);
  assert.equal(simulateStravaLeg(race, team, first, race.endsAt + 60_000, { legId: 'leg-1' }), sync);
  const after = snapshot(race, race.endsAt).teams.find(item => item.id === team)!;
  assert.equal(after.completedLegs, 1);
  assert.equal(after.runner, undefined);
});

test('ignores phone fixes after the race cutoff in matched Strava distances', () => {
  const race = start();
  const cutoff = race.endsAt;
  phoneLap(race, cutoff - lapMs - 30_000);
  const fix = { lat: 37.77, lng: -122.45, speed: 4, accuracy: 5 };
  recordSample(race, team, first, { ...fix, at: cutoff - 10_000 }, cutoff - 10_000);
  recordSample(race, team, first, { ...fix, at: cutoff }, cutoff - 1_000);
  recordSample(race, team, first, { ...fix, at: cutoff + 1_000 }, cutoff - 1_000);
  assert.deepEqual(race.samples.slice(-3).map(sample => sample.metres), [0, 40, 4]);

  const sync = simulateStravaLeg(race, team, first, cutoff + 2_000);
  const view = snapshot(race, cutoff + 2_000);
  assert.equal(sync.distanceMetres, 392);
  assert.equal(view.stravaSyncs.find(item => item.id === sync.id)?.relayMetres, 400);
  assert.equal(view.teams.find(item => item.id === team)?.metres, 6200);
  assert.equal(view.teams.find(item => item.id === team)?.stravaDelta, -8);
});
