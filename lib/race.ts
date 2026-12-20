export const tracks = ['Startup', 'Indie'] as const;
export const harnesses = ['devin', 'claude-code', 'codex', 'cursor', 'generic'] as const;
export type Harness = typeof harnesses[number];
export type Track = typeof tracks[number];
export type Motion = 'Moving' | 'Below pace' | 'Stationary' | 'Unknown';
export type PenaltyMode = 'points' | 'time';
export type Decision = 'pending' | 'confirmed' | 'dismissed';

export interface Team {
  id: string;
  name: string;
  track: Track;
  build: string;
  projectScore: number;
  seedMetres: number;
  seedRate: number;
  strava?: string;
}

export interface Member { id: string; teamId: string; name: string }
export interface Leg { id: string; teamId: string; memberId: string; start: number; end?: number }
export interface Fix { at: number; lat: number; lng: number; accuracy: number; speed?: number; motion?: number }
export interface Sample {
  legId: string;
  at: number;
  speed: number | null;
  slowSince: number | null;
  metres: number;
  source: 'phone' | 'simulation';
  fix?: Fix;
}
export interface Activity {
  id: string;
  teamId: string;
  memberId: string;
  at: number;
  harness: Harness;
  kind: 'human' | 'autonomous' | 'usage';
  inputTokens?: number;
  outputTokens?: number;
}
export interface Violation {
  event: Activity;
  reason: 'No active runner' | 'Not the active runner' | 'Stationary' | 'Below pace' | 'Motion unverified';
  decision: Decision;
  proposed: PenaltyMode | null;
  applied?: PenaltyMode;
  appliedAt?: number;
}
export interface Race {
  id: string;
  startsAt: number;
  endsAt: number;
  minSpeed: number;
  penaltyMode: PenaltyMode;
  teams: Team[];
  members: Member[];
  legs: Leg[];
  samples: Sample[];
  activities: Activity[];
  violations: Violation[];
  exchanges: Map<string, { code: string; expires: number }>;
}

export class RaceError extends Error {}
export const DURATION = 5.5 * 60 * 60 * 1000;
export const FRESH_MS = 15_000;
export const STOP_MS = 30_000;
export const STOP_SPEED = 0.25;
export const POINTS_RATE = 0.05;
export const NEUTRAL_MS = 120_000;
export const SANCTION_CAP = 0.25;
const MAX_SPEED = 9;
const seedNames = [
  ['Packet Relay', 'AI incident handoff'], ['Milepost', 'Transit route planner'],
  ['Overclock', 'Voice-first code review'], ['Stride Labs', 'Run club companion'],
  ['Sidequest', 'Accessible city guide'], ['Pacekeepers', 'Shared training plans'],
  ['Split Decision', 'Live race commentary'], ['Draft Mode', 'Collaborative story editor'],
];
const memberNames = ['Maya', 'Eli', 'Noor', 'Sam', 'Inez', 'Jules', 'Kai', 'Ari', 'Nia', 'Sol', 'Remy', 'Kit'];

export function createRace(id: string, now: number): Race {
  const race: Race = {
    id, startsAt: now - 67 * 60_000, endsAt: now - 67 * 60_000 + DURATION,
    minSpeed: 1.4, penaltyMode: 'points', teams: [], members: [], legs: [],
    samples: [], activities: [], violations: [], exchanges: new Map(),
  };
  for (const track of tracks) {
    for (let index = 0; index < 20; index++) {
      const teamId = `${track.toLowerCase()}-${index + 1}`;
      const seed = seedNames[(index + (track === 'Indie' ? 4 : 0)) % seedNames.length];
      race.teams.push({
        id: teamId, name: index < 8 ? seed[0] : `${seed[0]} ${Math.floor(index / 8) + 1}`, track,
        build: seed[1], projectScore: 60 + (index * 9 + (track === 'Indie' ? 18 : 34)) % 38,
        seedMetres: 5800 + (index * 1293) % 4400, seedRate: index === 0 ? 0 : 0.7 + (index % 7) * 0.13,
      });
      for (let runner = 0; runner < 3; runner++) {
        race.members.push({ id: `${teamId}-${runner + 1}`, teamId, name: memberNames[(index * 3 + runner + (track === 'Indie' ? 3 : 0)) % memberNames.length] });
      }
      if (index && index % 6 !== 0) {
        race.legs.push({ id: `seed-${teamId}`, teamId, memberId: `${teamId}-1`, start: now - 7 * 60_000 });
      }
    }
  }
  ingest(race, { id: 'seed-1', teamId: 'startup-2', memberId: 'startup-2-2', harness: 'claude-code', kind: 'human', at: now - 130_000 }, now);
  ingest(race, { id: 'seed-2', teamId: 'indie-2', memberId: 'indie-2-1', harness: 'devin', kind: 'human', at: now - 75_000 }, now);
  ingest(race, { id: 'seed-3', teamId: 'indie-3', memberId: 'indie-3-2', harness: 'devin', kind: 'human', at: now - 52_000 }, now);
  review(race, 'devin:indie-3:seed-3', 'confirmed', 'points', now - 32_000);
  return race;
}

export function activeLeg(race: Race, teamId: string, at: number) {
  return race.legs.findLast(leg => leg.teamId === teamId && leg.start <= at && (leg.end === undefined || at < leg.end));
}

export function requireMember(race: Race, teamId: string, memberId: string) {
  if (!race.members.some(member => member.id === memberId && member.teamId === teamId)) throw new RaceError('Member is not on this team.');
}

export function requireWindow(race: Race, now: number) {
  if (now < race.startsAt || now >= race.endsAt) throw new RaceError('The coding window is closed.');
}

export function openExchange(race: Race, teamId: string, code: string, now: number) {
  requireWindow(race, now);
  if (!race.teams.some(team => team.id === teamId)) throw new RaceError('Team not found.');
  if (activeLeg(race, teamId, now)) throw new RaceError('The current runner must tap out first.');
  race.exchanges.set(teamId, { code, expires: now + 5 * 60_000 });
}

export function startLeg(race: Race, teamId: string, memberId: string, code: string, id: string, now: number) {
  requireWindow(race, now);
  requireMember(race, teamId, memberId);
  if (activeLeg(race, teamId, now)) throw new RaceError('The current runner must tap out first.');
  const exchange = race.exchanges.get(teamId);
  if (!exchange || exchange.code !== code || now >= exchange.expires) throw new RaceError('Use a current exchange-zone code from the organizer.');
  race.exchanges.delete(teamId);
  race.legs.push({ id, teamId, memberId, start: now });
}

export function endLeg(race: Race, teamId: string, memberId: string, now: number) {
  const leg = activeLeg(race, teamId, now);
  if (!leg || leg.memberId !== memberId) throw new RaceError('Only the active runner can tap out.');
  leg.end = Math.min(now, race.endsAt);
  race.exchanges.delete(teamId);
}

function distance(a: Fix, b: Fix) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function recordSample(race: Race, teamId: string, memberId: string, input: Fix | number, now: number) {
  requireWindow(race, now);
  const leg = activeLeg(race, teamId, now);
  if (!leg || leg.memberId !== memberId) throw new RaceError('Only the active runner can send motion.');
  const source = typeof input === 'number' ? 'simulation' : 'phone';
  const at = typeof input === 'number' ? now : input.at;
  const previous = race.samples.findLast(sample => sample.legId === leg.id);
  if (at < leg.start || at > now + 2000 || now - at > FRESH_MS || (previous && at <= previous.at)) return;
  const continuous = previous?.source === source && at - previous.at <= FRESH_MS;
  const seconds = continuous ? (at - previous.at) / 1000 : 0;
  let speed: number | null = null;
  let metres = 0;
  if (typeof input === 'number') {
    speed = input;
    metres = seconds * speed;
  } else if (input.accuracy <= 20) {
    const lastFix = continuous ? previous.fix : undefined;
    if (lastFix && lastFix.accuracy <= 20 && seconds >= 1) {
      const travelled = distance(lastFix, input);
      const credible = travelled >= Math.max(3, (lastFix.accuracy + input.accuracy) / 3);
      if (travelled / seconds <= MAX_SPEED) {
        speed = input.speed ?? (credible ? travelled / seconds : null);
        if (speed !== null && speed >= STOP_SPEED) metres = input.speed === undefined ? travelled : speed * seconds;
      }
    } else if (input.speed !== undefined) speed = input.speed;
  }
  const slowSince = speed !== null && speed < STOP_SPEED
    ? (continuous ? previous.slowSince ?? at : at)
    : null;
  race.samples.push({ legId: leg.id, at, speed, slowSince, metres, source, ...(typeof input === 'number' ? {} : { fix: input }) });
}

export function motionAt(race: Race, leg: Leg, at: number) {
  const sample = race.samples.findLast(item => item.legId === leg.id && item.at <= at);
  const age = sample ? at - sample.at : Infinity;
  const speed = sample && age <= FRESH_MS ? sample.speed : null;
  const status: Motion = speed === null ? 'Unknown' : speed < STOP_SPEED ? 'Stationary' : speed < race.minSpeed ? 'Below pace' : 'Moving';
  return {
    status, speed, stopExceeded: status === 'Stationary' && sample?.slowSince != null && sample.at - sample.slowSince >= STOP_MS,
    acceleration: sample?.fix?.motion ?? null,
  };
}

export function eventKey(event: Activity) {
  return `${event.harness}:${event.teamId}:${event.id}`;
}

export function ingest(race: Race, event: Activity, now: number) {
  requireMember(race, event.teamId, event.memberId);
  if (event.at > now + 2_000) throw new RaceError('Event timestamp is in the future.');
  if (race.activities.some(item => eventKey(item) === eventKey(event))) return false;
  race.activities.push(event);
  if (event.kind !== 'human' || event.at < race.startsAt || event.at >= race.endsAt) return true;
  const leg = activeLeg(race, event.teamId, event.at);
  const status = leg && leg.memberId === event.memberId ? motionAt(race, leg, event.at).status : null;
  const reason = !leg ? 'No active runner' : !status ? 'Not the active runner' : status === 'Moving' ? null
    : status === 'Unknown' ? 'Motion unverified' : status;
  if (reason) race.violations.unshift({ event, reason, decision: 'pending', proposed: reason === 'Motion unverified' ? null : race.penaltyMode });
  return true;
}

export function review(race: Race, id: string, decision: Exclude<Decision, 'pending'>, mode: PenaltyMode, now: number) {
  const violation = race.violations.find(item => eventKey(item.event) === id);
  if (!violation) throw new RaceError('Review item not found.');
  if (violation.reason === 'Motion unverified' && decision === 'confirmed') throw new RaceError('Missing motion alone cannot support a penalty.');
  if (decision === 'confirmed' && mode === 'time' && now >= race.endsAt) throw new RaceError('The race has ended. Use the announced late-ruling policy.');
  const sameSanction = violation.decision === 'confirmed' && violation.applied === mode;
  violation.decision = decision;
  violation.applied = decision === 'confirmed' ? mode : undefined;
  violation.appliedAt = decision === 'confirmed' ? (sameSanction ? violation.appliedAt : now) : undefined;
}

export function leaderboard(race: Race, now: number) {
  const at = Math.min(now, race.endsAt);
  return race.teams.map(team => {
    const legs = new Set(race.legs.filter(leg => leg.teamId === team.id).map(leg => leg.id));
    const liveLeg = now < race.endsAt ? activeLeg(race, team.id, at) : undefined;
    const samples = race.samples.filter(sample => legs.has(sample.legId) && sample.at <= at);
    const confirmed = race.violations.filter(item => item.event.teamId === team.id && item.decision === 'confirmed');
    const held = (time: number) => confirmed.some(item => item.applied === 'time' && item.appliedAt != null && time >= item.appliedAt && time < item.appliedAt + NEUTRAL_MS);
    const seedStart = race.startsAt + 67 * 60_000;
    const seeded = team.seedMetres + Math.max(0, at - seedStart) / 1000 * team.seedRate;
    const timeMetres = samples.reduce((total, sample) => total + (held(sample.at) ? sample.metres : 0), 0);
    const ranges = confirmed.filter(item => item.applied === 'time' && item.appliedAt != null)
      .map(item => [Math.max(seedStart, item.appliedAt!), Math.min(at, item.appliedAt! + NEUTRAL_MS)])
      .filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
    let until = seedStart;
    let heldSeconds = 0;
    for (const [start, end] of ranges) {
      heldSeconds += Math.max(0, end - Math.max(start, until)) / 1000;
      until = Math.max(until, end);
    }
    const metres = seeded + samples.reduce((total, sample) => total + sample.metres, 0);
    const scoredMetres = Math.max(0, metres - timeMetres - heldSeconds * team.seedRate);
    const deduction = Math.min(SANCTION_CAP, confirmed.filter(item => item.applied === 'points').length * POINTS_RATE);
    return {
      ...team, metres, scoredMetres, deduction, score: scoredMetres / 1000 * team.projectScore * (1 - deduction),
      confirmed: confirmed.length, runner: liveLeg ? race.members.find(member => member.id === liveLeg.memberId) : undefined,
      ...(liveLeg ? motionAt(race, liveLeg, at) : { status: 'Unknown' as Motion, stopExceeded: false, speed: null, acceleration: null }),
    };
  }).sort((a, b) => b.score - a.score);
}

export function snapshot(race: Race, now: number) {
  const seedStart = race.startsAt + 67 * 60_000;
  const tick = Math.floor((Math.min(now, race.endsAt - 1) - seedStart) / 35_000);
  if (tick > 0) {
    const teamId = `startup-${tick % 18 + 2}`;
    ingest(race, {
      id: `sim-${tick}`, teamId, memberId: `${teamId}-2`, harness: 'codex',
      at: seedStart + tick * 35_000, kind: tick % 3 === 0 ? 'human' : 'usage',
      ...(tick % 3 === 0 ? {} : { inputTokens: 1480 + tick, outputTokens: 390 }),
    }, now);
  }
  const total = { events: 0, input: 0, output: 0 };
  const byTeam: Record<string, typeof total> = {};
  for (const event of race.activities) {
    const team = byTeam[event.teamId] ??= { events: 0, input: 0, output: 0 };
    const input = event.inputTokens ?? 0;
    const output = event.outputTokens ?? 0;
    team.events++; team.input += input; team.output += output;
    total.events++; total.input += input; total.output += output;
  }
  return {
    startsAt: race.startsAt, endsAt: race.endsAt, now, minSpeed: race.minSpeed, penaltyMode: race.penaltyMode,
    teams: leaderboard(race, now), members: race.members, violations: race.violations, exchanges: Object.fromEntries(race.exchanges),
    usage: { ...total, byTeam },
  };
}

export type Snapshot = ReturnType<typeof snapshot>;
