import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openJournal } from '../lib/journal.ts';
import type { Command } from '../lib/journal.ts';
import { activeLeg, eventKey, harnesses, leaderboard, NEUTRAL_MS, snapshot } from '../lib/race.ts';
import type { Activity } from '../lib/race.ts';
import { coverage, deskView, hashSecret, publicBoard } from '../lib/raceday.ts';

// One test per race invariant in CONSTRAINTS.md, named by its ID. Editing one of these is a rule change.

const t0 = Date.UTC(2027, 3, 10, 9);
const zone = { lat: 51.5, lng: -0.1, radius: 30 };
const inZone = (at: number) => ({ at, lat: 51.5, lng: -0.1, accuracy: 5 });
const far = (at: number) => ({ at, lat: 51.502, lng: -0.1, accuracy: 5 });
const runners = ['Ada', 'Bo', 'Cy'];
let files = 0;
const dir = mkdtempSync(join(tmpdir(), 'runhack-'));

function open(path = join(dir, `race-${files++}.jsonl`)) {
  return { path, journal: openJournal(path, 'race', { startsAt: t0, zone }) };
}

function seeded() {
  const { path, journal } = open();
  const run = (command: Command) => journal.commit(command);
  run({ at: t0 - 1000, type: 'team.add', team: { id: 'acme', name: 'Acme', track: 'Startup', runners } });
  run({ at: t0 - 1000, type: 'team.add', team: { id: 'solo', name: 'Solo', track: 'Indie', runners } });
  for (const id of ['acme-1', 'acme-2', 'acme-3', 'solo-1']) run({ at: t0 - 900, type: 'checkin', memberId: id, present: true });
  run({ at: t0, type: 'clock', action: 'start' });
  return { path, journal, race: journal.race, run };
}

function pair(run: (command: Command) => unknown, memberId: string, at: number, code = `code-${memberId}`, token = `token-${memberId}-0123456789abcdef`) {
  run({ at, type: 'pairing.issue', codeHash: hashSecret(code), teamId: 'acme', memberId, harness: 'claude-code', path: 'hook' });
  run({ at, type: 'pairing.redeem', codeHash: hashSecret(code), tokenHash: hashSecret(token), id: `conn-${memberId}` });
  return token;
}

const tapIn = (memberId: string, at: number, id = `leg-${at}`): Command =>
  ({ at, type: 'handoff', event: { id, teamId: 'acme', memberId, action: 'in', method: 'geofence', fix: inZone(at) } });
const prompt = (memberId: string, at: number, extra: object = {}): Command =>
  ({ at, type: 'activity', event: { id: `p-${at}`, teamId: 'acme', memberId, at, harness: 'claude-code', kind: 'human', ...extra } as Activity });
const moving = (memberId: string, at: number, speed: number): Command =>
  ({ at, type: 'sample', teamId: 'acme', memberId, fix: { ...far(at), speed } });

test('R1: a human prompt is stored as fact, UTC time and sender only', () => {
  const { race, run, path } = seeded();
  run(tapIn('acme-1', t0));
  run(prompt('acme-1', t0 + 1000, { prompt: 'rewrite the auth module', cwd: '/home/ada/secret-repo', transcript_path: '/tmp/t.json' }));
  assert.deepEqual(Object.keys(race.activities[0]).sort(), ['at', 'harness', 'id', 'kind', 'memberId', 'teamId']);
  const disk = readFileSync(path, 'utf8');
  for (const leak of ['rewrite the auth module', 'secret-repo', 'transcript_path']) assert.equal(disk.includes(leak), false);
  assert.equal(JSON.stringify(snapshot(race, t0 + 2000)).includes('rewrite'), false);
});

test('R2: a team has exactly 3 runners and at most 1 active runner', () => {
  const { race, run } = seeded();
  assert.throws(() => run({ at: t0, type: 'team.add', team: { id: 'duo', name: 'Duo', track: 'Startup', runners: ['A', 'B'] } }), /exactly 3 runners/);
  assert.throws(() => run({ at: t0, type: 'team.add', team: { id: 'quad', name: 'Quad', track: 'Startup', runners: ['A', 'B', 'C', 'D'] } }), /exactly 3 runners/);
  run(tapIn('acme-1', t0));
  run(tapIn('acme-2', t0 + 60_000));
  for (const at of [t0 + 1, t0 + 60_000, t0 + 90_000]) {
    assert.equal(race.legs.filter(leg => leg.teamId === 'acme' && leg.start <= at && (leg.end === undefined || at < leg.end)).length, 1);
  }
  assert.equal(activeLeg(race, 'acme', t0 + 90_000)?.memberId, 'acme-2');
});

test('R3: a phone tap from outside the handoff zone is refused, however vague the fix', () => {
  const { race, run } = seeded();
  const fix = (at: number, metres: number, accuracy: number) => ({ at, lat: zone.lat + metres / 111_195, lng: zone.lng, accuracy });
  const tap = (at: number, metres: number, accuracy: number): Command => ({ at, type: 'handoff', event: { id: `leg-${at}`, teamId: 'acme', memberId: 'acme-1', action: 'in', method: 'geofence', fix: fix(at, metres, accuracy) } });
  for (const accuracy of [5, 20, 50]) assert.throws(() => run(tap(t0, zone.radius + 15, accuracy)), /outside the handoff zone/);
  assert.throws(() => run(tap(t0, zone.radius + 1, 25)), /outside the handoff zone/);
  assert.equal(race.legs.length, 0);
  run(tap(t0, zone.radius - 1, 25));
  assert.equal(activeLeg(race, 'acme', t0)?.memberId, 'acme-1');
});

test('R3: a runner change is a tap-out in the handoff zone, by geofence, kiosk, mat or marshal', () => {
  const { race, run } = seeded();
  const outside: Command = { at: t0, type: 'handoff', event: { id: 'l1', teamId: 'acme', memberId: 'acme-1', action: 'in', method: 'geofence', fix: far(t0) } };
  assert.throws(() => run(outside), /outside the handoff zone/);
  assert.throws(() => run({ at: t0, type: 'handoff', event: { id: 'l1', teamId: 'acme', memberId: 'acme-1', action: 'in', method: 'geofence' } }), /No current location/);
  assert.throws(() => run({ at: t0, type: 'handoff', event: { id: 'l1', teamId: 'acme', memberId: 'acme-1', action: 'in', method: 'geofence', fix: inZone(t0 - 60_000) } }), /No current location/);
  run(tapIn('acme-1', t0));
  run(moving('acme-1', t0 + 5000, 3));
  assert.throws(() => run(tapIn('acme-2', t0 + 6000)), /has not reached the handoff zone/);
  assert.throws(() => run({ at: t0 + 6000, type: 'handoff', event: { id: 'x', teamId: 'acme', memberId: 'acme-1', action: 'out', method: 'geofence', fix: far(t0 + 6000) } }), /outside the handoff zone/);
  assert.throws(() => run({ at: t0 + 6000, type: 'handoff', event: { id: 'x', teamId: 'acme', memberId: 'acme-3', action: 'out', method: 'marshal' } }), /Only the active runner/);
  for (const [index, method] of (['kiosk', 'rfid-mat', 'marshal'] as const).entries()) {
    run({ at: t0 + 10_000 * (index + 1), type: 'handoff', event: { id: `m-${method}`, teamId: 'acme', memberId: `acme-${(index + 1) % 3 + 1}`, action: 'in', method } });
  }
  assert.deepEqual(race.legs.map(leg => leg.startMethod), ['geofence', 'kiosk', 'rfid-mat', 'marshal']);
  assert.equal(JSON.stringify(readdirSync('app').concat(readdirSync('lib'))).toLowerCase().includes('baton'), false);
});

test('R4: a lap not completed at tap-out does not count', () => {
  const { race, run } = seeded();
  run({ at: t0, type: 'tracking.mode', mode: 'rfid' });
  run(tapIn('acme-1', t0 + 1000));
  const chip = (at: number): Command => ({ at, type: 'chip', read: { readerId: 'finish', tagId: 'tag-1', at }, readerId: 'finish', tags: { 'tag-1': 'acme-1' } });
  run(chip(t0 + 2000));
  run(chip(t0 + 62_000));
  assert.equal(leaderboard(race, t0 + 63_000).find(team => team.id === 'acme')?.laps.length, 1);
  run({ at: t0 + 100_000, type: 'handoff', event: { id: 'out', teamId: 'acme', memberId: 'acme-1', action: 'out', method: 'geofence', fix: inZone(t0 + 100_000) } });
  assert.equal(run(chip(t0 + 125_000)), 'ignored');
  assert.equal(leaderboard(race, t0 + 130_000).find(team => team.id === 'acme')?.laps.length, 1);
});

test('R5: a division holds at most 20 teams', () => {
  const { race, run } = seeded();
  for (const track of ['Startup', 'Indie'] as const) {
    for (let index = 1; index < 20; index++) run({ at: t0, type: 'team.add', team: { id: `${track.toLowerCase()}-${index}`, name: `Team ${index}`, track, runners } });
    assert.throws(() => run({ at: t0, type: 'team.add', team: { id: `${track.toLowerCase()}-over`, name: 'Over', track, runners } }), /division is full at 20/);
  }
  assert.equal(race.teams.length, 40);
  assert.equal(race.members.length, 120);
});

test('R6: indie teams connect Devin only; startups connect any supported or custom harness', () => {
  const { race, run } = seeded();
  const issue = (teamId: string, harness: Command & { type: 'pairing.issue' } extends { harness: infer H } ? H : never, path: 'hook' | 'workspace' | 'phone' = 'hook', label?: string) =>
    run({ at: t0, type: 'pairing.issue', codeHash: hashSecret(`${teamId}-${harness}-${path}`), teamId, memberId: `${teamId}-1`, harness, path, label });
  assert.throws(() => issue('solo', 'claude-code'), /Indie teams build on Devin/);
  assert.throws(() => issue('solo', 'custom'), /Indie teams build on Devin/);
  issue('solo', null, 'phone');
  run({ at: t0, type: 'team.link', teamId: 'solo', devinOrg: 'org-solo' });
  for (const harness of ['claude-code', 'codex', 'cursor', 'factory', 'pi', 'opencode', 't3'] as const) issue('acme', harness);
  issue('acme', 'custom', 'workspace', 'Acme Agent');
  assert.equal(race.pairings.find(item => item.harness === 'custom')?.label, 'Acme Agent');
  assert.deepEqual([...harnesses].sort(), ['claude-code', 'codex', 'cursor', 'custom', 'devin', 'factory', 'generic', 'opencode', 'pi', 't3']);
});

test('R7: an automatic sanction is only a prospective 120 second hold for stationary, non-active or no-runner prompts', () => {
  const { race, run } = seeded();
  run(prompt('acme-1', t0 + 500));
  run(tapIn('acme-1', t0 + 1000));
  run(prompt('acme-2', t0 + 2000));
  run(moving('acme-1', t0 + 3000, 0));
  run(prompt('acme-1', t0 + 3500));
  run(moving('acme-1', t0 + 5000, 1));
  run(prompt('acme-1', t0 + 5500));
  run(moving('acme-1', t0 + 7000, 3));
  run(prompt('acme-1', t0 + 7500));
  run(prompt('acme-1', t0 + 60_000));
  const byReason = Object.fromEntries(race.violations.map(item => [item.reason, item]));
  assert.deepEqual(Object.keys(byReason).sort(), ['Below pace', 'Motion unverified', 'No active runner', 'Not the active runner', 'Stationary']);
  for (const reason of ['No active runner', 'Not the active runner', 'Stationary']) {
    assert.equal(byReason[reason].applied, 'time');
    assert.equal(byReason[reason].appliedAt, byReason[reason].event.at);
  }
  for (const reason of ['Below pace', 'Motion unverified']) assert.equal(byReason[reason].applied, undefined);
  assert.equal(NEUTRAL_MS, 120_000);
  assert.equal(race.violations.some(item => item.applied === 'points'), false);
});

test('R8: a points deduction exists only after a marshal confirms it; missing motion alone never sanctions', () => {
  const { race, run } = seeded();
  run(tapIn('acme-1', t0 + 1000));
  run(moving('acme-1', t0 + 2000, 1));
  run(prompt('acme-1', t0 + 2500));
  run(prompt('acme-1', t0 + 90_000));
  const deduction = () => leaderboard(race, t0 + 100_000).find(team => team.id === 'acme')?.deduction;
  assert.equal(deduction(), 0);
  const unverified = race.violations.find(item => item.reason === 'Motion unverified');
  assert.ok(unverified);
  assert.throws(() => run({ at: t0 + 95_000, type: 'review', id: eventKey(unverified.event), decision: 'confirmed', mode: 'points' }), /Missing motion alone/);
  const slow = race.violations.find(item => item.reason === 'Below pace');
  assert.ok(slow);
  run({ at: t0 + 96_000, type: 'review', id: eventKey(slow.event), decision: 'confirmed', mode: 'points' });
  assert.equal(deduction(), 0.05);
});

test('R9: a stop over 30 seconds and a below-pace prompt go to the marshal queue with no automatic sanction', () => {
  const { race, run } = seeded();
  run(tapIn('acme-1', t0));
  for (let second = 1; second <= 40; second += 3) run(moving('acme-1', t0 + second * 1000, 0));
  const stops = race.violations.filter(item => item.reason === 'Stopped over 30s');
  assert.equal(stops.length, 1);
  assert.equal(stops[0].decision, 'pending');
  assert.equal(stops[0].applied, undefined);
  assert.equal(stops[0].event.harness, 'motion');
  run(moving('acme-1', t0 + 43_000, 1));
  run(prompt('acme-1', t0 + 43_500));
  const slow = race.violations.find(item => item.reason === 'Below pace');
  assert.equal(slow?.applied, undefined);
  assert.equal(race.minSpeed, 1.4);
});

test('R10: a harness that reports nothing is opaque and no telemetry is invented for it', () => {
  const { race, run } = seeded();
  assert.equal(coverage(race, 'acme'), 'opaque');
  pair(run, 'acme-1', t0 - 500);
  assert.equal(coverage(race, 'acme'), 'paired');
  run(tapIn('acme-1', t0));
  snapshot(race, t0 + 3_600_000);
  assert.equal(race.activities.length, 0);
  run(prompt('acme-1', t0 + 1000));
  assert.equal(coverage(race, 'acme'), 'live');
  assert.equal(coverage(race, 'solo'), 'opaque');
});

test('R11: a disputed marshal incident is overturned only with telemetry covering that moment', () => {
  const { race, run } = seeded();
  run(tapIn('acme-1', t0));
  const file = (id: string, at: number): Command => ({ at, type: 'incident', id, teamId: 'acme', memberId: 'acme-2', reason: 'Prompting by a non-active runner', observedAt: at });
  run(file('i1', t0 + 10_000));
  const key = (id: string) => eventKey({ harness: 'marshal', teamId: 'acme', id });
  assert.equal(race.violations[0].applied, undefined);
  run({ at: t0 + 20_000, type: 'dispute', id: key('i1'), teamId: 'acme' });
  assert.throws(() => run({ at: t0 + 30_000, type: 'review', id: key('i1'), decision: 'dismissed', mode: 'points' }), /marshal's observation stands/);
  run({ at: t0 + 30_000, type: 'review', id: key('i1'), decision: 'confirmed', mode: 'points' });
  pair(run, 'acme-2', t0 + 40_000);
  run(file('i2', t0 + 35_000));
  run({ at: t0 + 45_000, type: 'dispute', id: key('i2'), teamId: 'acme' });
  assert.throws(() => run({ at: t0 + 46_000, type: 'review', id: key('i2'), decision: 'dismissed', mode: 'points' }), /observation stands/);
  run(file('i3', t0 + 50_000));
  run({ at: t0 + 55_000, type: 'dispute', id: key('i3'), teamId: 'acme' });
  run({ at: t0 + 56_000, type: 'review', id: key('i3'), decision: 'dismissed', mode: 'points' });
  assert.throws(() => run({ at: t0 + 57_000, type: 'dispute', id: key('i1'), teamId: 'solo' }), /not found/);
  assert.throws(() => run({ at: t0 + 58_000, type: 'incident', id: 'i4', teamId: 'acme', memberId: 'acme-2', reason: 'Looked suspicious', observedAt: t0 + 58_000 }), /listed incident type/);
});

test('R12: the public board carries no pending allegation, code, token, position or contact detail', () => {
  const { race, run } = seeded();
  run({ at: t0 - 800, type: 'runner.set', memberId: 'acme-1', github: 'ada-gh', devinUser: 'email|ada-devin' });
  run({ at: t0 - 800, type: 'team.link', teamId: 'acme', githubOwner: 'runhack-acme', devinOrg: 'org-acme' });
  const token = pair(run, 'acme-1', t0 - 700);
  run({ at: t0 - 600, type: 'pairing.issue', codeHash: hashSecret('unused-code'), teamId: 'acme', memberId: 'acme-2', harness: 'codex', path: 'hook' });
  run(tapIn('acme-1', t0));
  run(moving('acme-1', t0 + 1000, 1));
  run(prompt('acme-1', t0 + 1500));
  run({ at: t0 + 2000, type: 'incident', id: 'seen', teamId: 'acme', memberId: 'acme-2', reason: 'Prompting by a non-active runner', observedAt: t0 + 2000 });
  assert.equal(race.violations.filter(item => item.decision === 'pending').length, 2);
  const board = JSON.stringify(publicBoard(race, t0 + 3000));
  for (const secret of [token, hashSecret(token), hashSecret('unused-code'), 'pending', 'decision', 'violations', 'reason', 'non-active runner', 'ada-gh', 'ada-devin', 'org-acme', 'runhack-acme', '51.5', '"lat"', 'accuracy', 'tokenHash', 'codeHash']) {
    assert.equal(board.includes(secret), false, secret);
  }
  assert.equal(board.includes('Ada prompted Claude Code'), true);
});

test('R13: pairing codes and tokens are stored as SHA-256 hashes and a code works once', () => {
  const { race, run, path } = seeded();
  const token = pair(run, 'acme-1', t0, 'one-time-code', 'plain-token-0123456789-abcdefgh');
  assert.throws(() => run({ at: t0 + 1, type: 'pairing.redeem', codeHash: hashSecret('one-time-code'), tokenHash: hashSecret('another-token-0123456789-abc'), id: 'again' }), /not valid/);
  run({ at: t0 + 2, type: 'pairing.issue', codeHash: hashSecret('stale'), teamId: 'acme', memberId: 'acme-2', harness: 'codex', path: 'hook' });
  assert.throws(() => run({ at: t0 + 25 * 3_600_000, type: 'pairing.redeem', codeHash: hashSecret('stale'), tokenHash: hashSecret('late-token-0123456789-abcdefgh'), id: 'late' }), /not valid/);
  assert.throws(() => run({ at: t0 + 3, type: 'pairing.issue', codeHash: 'plain-code', teamId: 'acme', memberId: 'acme-2', harness: 'codex', path: 'hook' }), /Invalid pairing code/);
  const stored = readFileSync(path, 'utf8') + JSON.stringify(race.connections) + JSON.stringify(race.pairings) + JSON.stringify(deskView(race, t0 + 4));
  for (const plain of [token, 'one-time-code']) assert.equal(stored.includes(plain), false);
  assert.equal(race.connections[0].tokenHash, hashSecret(token));
});

test('R14: every accepted change is journalled and a replay rebuilds the same race', () => {
  const { race, run, path, journal } = seeded();
  pair(run, 'acme-1', t0 - 500);
  run({ at: t0 - 400, type: 'runner.set', memberId: 'acme-2', github: 'bo-gh' });
  run({ at: t0 - 400, type: 'team.link', teamId: 'acme', githubOwner: 'runhack/acme' });
  run(tapIn('acme-1', t0));
  run(moving('acme-1', t0 + 1000, 0));
  run(prompt('acme-1', t0 + 1500));
  run(tapIn('acme-2', t0 + 60_000));
  run({ at: t0 + 61_000, type: 'repo', event: { id: 'd1', teamId: 'acme', memberId: 'acme-2', at: t0 + 61_000, kind: 'push', commits: 3 } });
  run({ at: t0 + 62_000, type: 'score', teamId: 'acme', score: 80 });
  assert.throws(() => run(tapIn('acme-9', t0 + 63_000)));
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  assert.equal(lines.length, journal.entries + 1);
  assert.equal(lines.some(line => line.includes('acme-9')), false);
  const replayed = open(path).journal;
  assert.equal(replayed.skipped, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot(replayed.race, t0 + 70_000))), JSON.parse(JSON.stringify(snapshot(race, t0 + 70_000))));
  assert.deepEqual(deskView(replayed.race, t0 + 70_000), deskView(race, t0 + 70_000));
});

test('R15: a live race accepts no simulated or synthetic event', () => {
  const { race, run } = seeded();
  run(tapIn('acme-1', t0));
  assert.throws(() => run({ at: t0 + 1000, type: 'sample', teamId: 'acme', memberId: 'acme-1', fix: 3 as never }), /phone fixes only/);
  assert.throws(() => run({ at: t0 + 1000, type: 'handoff', event: { id: 'c', teamId: 'acme', memberId: 'acme-2', action: 'in', method: 'code' } }), /only used in the rehearsal/);
  snapshot(race, t0 + 2 * 3_600_000);
  assert.equal(race.activities.length + race.stravaSyncs.length, 0);
  assert.equal(race.samples.some(sample => sample.source === 'simulation'), false);
  assert.equal(race.teams.every(team => team.seedMetres === 0 && team.seedRate === 0), true);
  const route = readFileSync('app/api/race/route.ts', 'utf8');
  assert.match(route, /demoOnly/);
});

test('R16: the platform sends no email', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies?: object; devDependencies?: object };
  const mail = /nodemailer|sendgrid|mailgun|postmark|resend|smtp|mailchimp|agentmail|\bses\b/i;
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) assert.equal(mail.test(name), false, name);
  const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(folder, entry.name)) : /\.(ts|tsx|mjs)$/.test(entry.name) ? [join(folder, entry.name)] : []);
  for (const file of [...walk('app'), ...walk('lib'), ...walk('scripts')]) {
    assert.equal(/nodemailer|sendgrid|mailgun|smtp:\/\/|api\.resend\.com|sendMail\(/i.test(readFileSync(file, 'utf8')), false, file);
  }
});

test('R17: a prompt after the finish is not shown on the public board', () => {
  const { journal, race } = seeded();
  journal.commit({ at: t0 + 1000, type: 'handoff', event: { id: 'h1', teamId: 'acme', memberId: 'acme-1', action: 'in', method: 'marshal' } });
  const prompt = (id: string, at: number) => journal.commit({ at, type: 'activity', event: { id, at, harness: 'codex', teamId: 'acme', memberId: 'acme-1', kind: 'human' } });
  prompt('p1', t0 + 2000);
  journal.commit({ at: t0 + 3000, type: 'clock', action: 'finish' });
  prompt('p2', t0 + 4000);
  assert.equal(publicBoard(race, t0 + 5000).teams.find(team => team.id === 'acme')?.prompts, 1);
});

test('R14: gates added after the race was opened survive a restart without them', () => {
  const { path } = open();
  const gates = [{ lat: 51.5, lng: -0.1 }, { lat: 51.501, lng: -0.1 }];
  assert.deepEqual(openJournal(path, 'race', { startsAt: t0, zone, gates }).race.timing.gates, gates);
  assert.deepEqual(openJournal(path, 'race', { startsAt: t0, zone }).race.timing.gates, gates);
});

test('R14: a record torn by a crash is dropped and the journal stays readable', () => {
  const { path, run } = seeded();
  run({ at: t0 + 1000, type: 'handoff', event: { id: 'h1', teamId: 'acme', memberId: 'acme-1', action: 'in', method: 'marshal' } });
  appendFileSync(path, '{"at":1,"type":"hand');
  const reopened = openJournal(path, 'race', { startsAt: t0, zone });
  assert.equal(reopened.skipped, 1);
  reopened.commit({ at: t0 + 2000, type: 'handoff', event: { id: 'h2', teamId: 'acme', memberId: 'acme-2', action: 'in', method: 'marshal' } });
  const again = openJournal(path, 'race', { startsAt: t0, zone });
  assert.equal(again.skipped, 0);
  assert.equal(activeLeg(again.race, 'acme', t0 + 3000)?.memberId, 'acme-2');
});

test('R14: a journal holding only a torn header is opened afresh with its configuration written', () => {
  const path = join(dir, `race-${files++}.jsonl`);
  appendFileSync(path, '{"type":"race.op');
  openJournal(path, 'race', { startsAt: t0, zone });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8').split('\n')[0]), { type: 'race.open', config: { startsAt: t0, zone } });
});

test('R13: a pairing code entered in the wrong place is refused without being spent', () => {
  const { journal } = open();
  journal.commit({ at: t0 - 1000, type: 'team.add', team: { id: 'acme', name: 'Acme', track: 'Startup', runners } });
  journal.commit({ at: t0 - 900, type: 'pairing.issue', codeHash: hashSecret('TOOLCODE'), teamId: 'acme', memberId: 'acme-1', harness: 'codex', path: 'hook' });
  const redeem = (device: 'phone' | 'tool') => journal.commit({ at: t0 - 800, type: 'pairing.redeem', codeHash: hashSecret('TOOLCODE'), tokenHash: hashSecret(`token-${device}`), id: `c-${device}`, device });
  assert.throws(() => redeem('phone'), /pairs a coding tool/);
  assert.equal(journal.race.connections.length, 0);
  redeem('tool');
  assert.equal(journal.race.connections.length, 1);
});

test('R17: one organizer-owned clock starts, pauses and finishes the race, and nothing outside it counts', () => {
  const { path, journal } = open();
  const race = journal.race;
  const run = (command: Command) => journal.commit(command);
  run({ at: t0 - 1000, type: 'team.add', team: { id: 'acme', name: 'Acme', track: 'Startup', runners } });
  run({ at: t0 - 1000, type: 'team.link', teamId: 'acme', githubOwner: 'runhack/acme' });
  run({ at: t0 - 900, type: 'checkin', memberId: 'acme-1', present: true });
  assert.throws(() => run(tapIn('acme-1', t0 + 60_000)), /has not started/);
  run(prompt('acme-1', t0 + 61_000));
  assert.equal(race.violations.length, 0);
  const gun = t0 + 120_000;
  run({ at: gun, type: 'clock', action: 'start' });
  assert.equal(race.startsAt, gun);
  assert.throws(() => run({ at: gun + 1, type: 'clock', action: 'start' }), /already started/);
  run(tapIn('acme-1', gun + 1000));
  run({ at: gun + 10_000, type: 'clock', action: 'pause', note: 'Medical on the back straight' });
  const end = race.endsAt;
  assert.throws(() => run(moving('acme-1', gun + 11_000, 0)), /paused/);
  run(prompt('acme-1', gun + 12_000));
  assert.equal(run({ at: gun + 13_000, type: 'repo', event: { id: 'paused', teamId: 'acme', at: gun + 13_000, kind: 'push', commits: 2 } }), false);
  assert.equal(race.violations.length, 0);
  assert.equal(publicBoard(race, gun + 14_000).clock.note, 'Medical on the back straight');
  assert.equal(race.timing.phone.size + race.timing.chip.size, 0);
  run({ at: gun + 70_000, type: 'clock', action: 'resume' });
  assert.equal(race.endsAt, end + 60_000);
  assert.equal(activeLeg(race, 'acme', gun + 71_000)?.memberId, 'acme-1');
  run({ at: gun + 80_000, type: 'clock', action: 'finish' });
  assert.equal(race.endsAt, gun + 80_000);
  assert.throws(() => run(tapIn('acme-1', gun + 81_000)), /coding window is closed/);
  run(prompt('acme-1', gun + 82_000));
  assert.equal(run({ at: gun + 83_000, type: 'repo', event: { id: 'late', teamId: 'acme', at: gun + 83_000, kind: 'push', commits: 9 } }), false);
  assert.equal(race.violations.length, 0);
  assert.equal(race.repoEvents.length, 0);
  assert.equal(publicBoard(race, gun + 90_000).clock.state, 'finished');
  assert.equal(open(path).journal.race.endsAt, race.endsAt);
});
