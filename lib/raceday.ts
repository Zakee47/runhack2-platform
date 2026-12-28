import { createHash, timingSafeEqual } from 'node:crypto';
import { harnessInfo } from './harnesses.ts';
import { createTiming, distance } from './laps.ts';
import {
  activeLeg, DURATION, eventKey, inPlay, FRESH_MS, harnesses, leaderboard, marshalReasons, NEUTRAL_MS, POINTS_RATE,
  RaceError, requireMember, requireWindow, review, tracks,
} from './race.ts';
import type {
  Connection, ConnectionPath, Decision, Fix, HandoffMethod, HandoffZone, Harness, PenaltyMode, Race, RepoEvent, Track,
} from './race.ts';

export const TEAMS_PER_TRACK = 20;
export const RUNNERS = 3;
export const PAIRING_MS = 24 * 60 * 60_000;
const paths: readonly ConnectionPath[] = ['devin-github', 'hook', 'workspace', 'phone'];

export interface RaceDayConfig { startsAt: number; lapMetres?: number; gates?: { lat: number; lng: number }[]; zone?: HandoffZone }

export function createRaceDay(id: string, config: RaceDayConfig): Race {
  const timing = createTiming();
  if (config.lapMetres !== undefined) timing.metres = config.lapMetres;
  // The built-in gates are the rehearsal course. A venue with no surveyed gates times laps by chip only.
  if (config.gates) timing.gates = config.gates;
  else { timing.gates = []; timing.mode = 'rfid'; }
  return {
    id, startsAt: config.startsAt, endsAt: config.startsAt + DURATION, minSpeed: 1.4, timing, teams: [], members: [], legs: [],
    samples: [], activities: [], stravaSyncs: [], devinConsumption: [], violations: [], exchanges: new Map(),
    mode: 'race', clock: { state: 'ready', pauses: [] }, checkIns: {}, pairings: [], connections: [], repoEvents: [], devinOrgs: {}, githubOwners: {},
    ...(config.zone ? { handoffZone: config.zone } : {}),
  };
}

export function hashSecret(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function sameHash(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function text(value: unknown, label: string, max: number, pattern?: RegExp) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || (pattern && !pattern.test(value.trim()))) throw new RaceError(`Invalid ${label}.`);
  return value.trim();
}

function team(race: Race, teamId: string) {
  const found = race.teams.find(item => item.id === teamId);
  if (!found) throw new RaceError('Team not found.');
  return found;
}

export function addTeam(race: Race, input: { id: string; name: string; track: Track; build?: string; runners: string[] }) {
  const id = text(input.id, 'team ID', 40, /^[a-z0-9][a-z0-9-]*$/);
  if (!tracks.includes(input.track)) throw new RaceError('Invalid division.');
  if (race.teams.some(item => item.id === id)) throw new RaceError('That team ID is taken.');
  if (race.teams.filter(item => item.track === input.track).length >= TEAMS_PER_TRACK) throw new RaceError(`The ${input.track} division is full at ${TEAMS_PER_TRACK} teams.`);
  if (!Array.isArray(input.runners) || input.runners.length !== RUNNERS) throw new RaceError(`A team has exactly ${RUNNERS} runners.`);
  const names = input.runners.map(name => text(name, 'runner name', 60));
  race.teams.push({ id, name: text(input.name, 'team name', 60), track: input.track, build: input.build?.trim().slice(0, 80) ?? '', projectScore: 0, seedMetres: 0, seedRate: 0 });
  names.forEach((name, index) => race.members.push({ id: `${id}-${index + 1}`, teamId: id, name }));
}

// Binds a runner to the handles their activity arrives under, so a prompt or push is attributed to a person.
export function setRunner(race: Race, memberId: string, input: { name?: string; github?: string | null; devinUser?: string | null }) {
  const member = race.members.find(item => item.id === memberId);
  if (!member) throw new RaceError('Runner not found.');
  if (input.name !== undefined) member.name = text(input.name, 'runner name', 60);
  if (input.github !== undefined) {
    if (input.github === null || input.github === '') delete member.github;
    else {
      const login = text(input.github, 'GitHub login', 39, /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/).toLowerCase();
      if (race.members.some(item => item.id !== memberId && item.github === login)) throw new RaceError('That GitHub login is bound to another runner.');
      member.github = login;
    }
  }
  if (input.devinUser !== undefined) {
    if (input.devinUser === null || input.devinUser === '') delete member.devinUser;
    else {
      const user = text(input.devinUser, 'Devin user ID', 120, /^[\w|.@-]+$/);
      if (race.members.some(item => item.id !== memberId && item.devinUser === user)) throw new RaceError('That Devin user is bound to another runner.');
      member.devinUser = user;
    }
  }
}

export function linkTeam(race: Race, teamId: string, input: { devinOrg?: string | null; githubOwner?: string | null }) {
  const found = team(race, teamId);
  if (input.devinOrg !== undefined) {
    if (!input.devinOrg) delete race.devinOrgs[teamId];
    else race.devinOrgs[teamId] = text(input.devinOrg, 'Devin organization ID', 80, /^org-[\w-]+$/);
  }
  if (input.githubOwner !== undefined) {
    if (!input.githubOwner) delete race.githubOwners[teamId];
    else {
      const owner = text(input.githubOwner, 'GitHub organization or repository', 140, /^[A-Za-z0-9-]+(?:\/[\w.-]+)?$/).toLowerCase();
      if (Object.entries(race.githubOwners).some(([other, value]) => other !== found.id && value === owner)) throw new RaceError('That GitHub organization or repository is linked to another team.');
      race.githubOwners[teamId] = owner;
    }
  }
}

export function checkIn(race: Race, memberId: string, present: boolean, now: number) {
  if (!race.members.some(item => item.id === memberId)) throw new RaceError('Runner not found.');
  if (present) race.checkIns[memberId] ??= now;
  else delete race.checkIns[memberId];
}

export function issuePairing(
  race: Race, input: { teamId: string; memberId: string; harness: Harness | null; path: ConnectionPath; label?: string }, codeHash: string, now: number,
) {
  const found = team(race, input.teamId);
  requireMember(race, input.teamId, input.memberId);
  if (!paths.includes(input.path) || input.path === 'devin-github') throw new RaceError('Devin and GitHub tracking is linked by the organizer, not paired with a code.');
  if (input.path === 'phone' ? input.harness !== null : !input.harness || !harnesses.includes(input.harness) || input.harness === 'generic' || input.harness === 'devin') {
    throw new RaceError(input.harness === 'devin' ? 'Devin is tracked through the team\'s Devin organization; no hook is needed.' : 'Choose a supported harness, or Custom.');
  }
  if (found.track === 'Indie' && input.path !== 'phone') throw new RaceError('Indie teams build on Devin. Link their Devin organization instead.');
  if (!/^[a-f0-9]{64}$/.test(codeHash)) throw new RaceError('Invalid pairing code.');
  const label = input.harness === 'custom' && input.label ? text(input.label, 'harness name', 40) : undefined;
  race.pairings = race.pairings.filter(item => item.expires > now && !(item.memberId === input.memberId && item.harness === input.harness && item.path === input.path));
  race.pairings.push({ codeHash, teamId: input.teamId, memberId: input.memberId, harness: input.harness, path: input.path, ...(label ? { label } : {}), expires: now + PAIRING_MS });
}

export function redeemPairing(race: Race, codeHash: string, tokenHash: string, id: string, now: number, device?: 'phone' | 'tool'): Connection {
  const index = race.pairings.findIndex(item => sameHash(item.codeHash, codeHash));
  const pairing = race.pairings[index];
  if (!pairing || now >= pairing.expires) throw new RaceError('That pairing code is not valid. Ask the check-in desk for a new one.');
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw new RaceError('Invalid connection token.');
  // Checked before the code is spent, so entering a code in the wrong place leaves it usable.
  if (device === 'phone' && pairing.path !== 'phone') throw new RaceError('That code pairs a coding tool. Run the command shown at the check-in desk instead.');
  if (device === 'tool' && pairing.path === 'phone') throw new RaceError('That code is for the runner phone page, not a terminal.');
  race.pairings.splice(index, 1);
  // A re-pair replaces the runner's earlier connection for the same tool, so a lost laptop or phone stops counting.
  for (const old of race.connections) {
    if (old.revokedAt === undefined && old.memberId === pairing.memberId && old.harness === pairing.harness && old.path === pairing.path) old.revokedAt = now;
  }
  const connection: Connection = {
    id, tokenHash, teamId: pairing.teamId, memberId: pairing.memberId, harness: pairing.harness, path: pairing.path,
    ...(pairing.label ? { label: pairing.label } : {}), createdAt: now,
  };
  race.connections.push(connection);
  return connection;
}

export function connectionByToken(race: Race, token: string | null | undefined) {
  if (!token || token.length < 24 || token.length > 200) return undefined;
  const hash = hashSecret(token);
  let match: Connection | undefined;
  for (const item of race.connections) if (sameHash(item.tokenHash, hash) && item.revokedAt === undefined) match = item;
  return match;
}

export function revokeConnection(race: Race, id: string, now: number) {
  const connection = race.connections.find(item => item.id === id);
  if (!connection) throw new RaceError('Connection not found.');
  connection.revokedAt ??= now;
}

export interface Handoff { id: string; teamId: string; memberId: string; action: 'in' | 'out'; method: HandoffMethod; fix?: Pick<Fix, 'at' | 'lat' | 'lng' | 'accuracy'> }

function inZone(zone: HandoffZone, fix: Pick<Fix, 'lat' | 'lng' | 'accuracy'>) {
  return fix.accuracy <= 50 && distance(zone, fix) <= zone.radius + Math.min(fix.accuracy, 25);
}

// The one handoff event every method posts: a phone geofence, a kiosk scan, an RFID mat, or a marshal's tablet.
// A tap-in while a teammate is still active taps that teammate out at the same instant, so a change is one action.
export function handoff(race: Race, event: Handoff, now: number) {
  requireWindow(race, now);
  requireMember(race, event.teamId, event.memberId);
  if (event.method === 'code') throw new RaceError('Handoff codes are only used in the rehearsal.');
  if (event.method === 'geofence') {
    if (!race.handoffZone) throw new RaceError('The handoff zone is not configured. Ask the handoff marshal to tap you through.');
    const fix = event.fix;
    if (!fix || now - fix.at > FRESH_MS || fix.at > now + 2000) throw new RaceError('No current location. Ask the handoff marshal to tap you through.');
    if (!inZone(race.handoffZone, fix)) throw new RaceError('You are outside the handoff zone.');
  }
  const current = activeLeg(race, event.teamId, now);
  if (event.action === 'out') {
    if (!current || current.memberId !== event.memberId) throw new RaceError('Only the active runner can tap out.');
    current.end = now;
    current.endMethod = event.method;
    return;
  }
  if (race.checkIns[event.memberId] === undefined) throw new RaceError('This runner has not checked in.');
  if (current?.memberId === event.memberId) throw new RaceError('This runner is already active.');
  if (current) {
    if (event.method === 'geofence' && race.handoffZone) {
      const last = race.samples.findLast(sample => sample.legId === current.id && sample.fix);
      if (last?.fix && now - last.at <= FRESH_MS && !inZone(race.handoffZone, last.fix)) throw new RaceError('Your teammate has not reached the handoff zone yet.');
    }
    current.end = now;
    current.endMethod = event.method;
  }
  race.legs.push({ id: event.id, teamId: event.teamId, memberId: event.memberId, start: now, startMethod: event.method });
}

// The single race clock. The start gun sets the window, a pause stops every credit and ruling and pushes the
// finish back by its length, and the finish whistle closes the window for good.
export function clock(race: Race, action: 'start' | 'pause' | 'resume' | 'finish', now: number, note?: string) {
  const state = race.clock;
  if (!state) throw new RaceError('The rehearsal has no race clock.');
  const open = state.pauses.at(-1);
  if (action === 'start') {
    if (state.state !== 'ready') throw new RaceError('The race has already started.');
    race.startsAt = now;
    race.endsAt = now + DURATION;
    state.state = 'running';
  } else if (action === 'pause') {
    if (state.state !== 'running' || now >= race.endsAt) throw new RaceError('Only a running race can be paused.');
    // A lap in progress is void: a crossing before the pause cannot pair with one after it.
    const reason = note ? { note: text(note, 'pause reason', 120) } : {};
    race.timing.phone.clear();
    race.timing.chip.clear();
    state.pauses.push({ from: now, ...reason });
    state.state = 'paused';
  } else if (action === 'resume') {
    if (state.state !== 'paused' || !open) throw new RaceError('The race is not paused.');
    open.to = now;
    race.endsAt += now - open.from;
    state.state = 'running';
  } else {
    if (state.state === 'ready' || state.state === 'finished') throw new RaceError('The race is not running.');
    if (open && open.to === undefined) open.to = now;
    race.endsAt = Math.min(race.endsAt, now);
    state.state = 'finished';
  }
}

export function fileIncident(race: Race, input: { id: string; teamId: string; memberId: string; reason: string; at: number }, now: number) {
  requireMember(race, input.teamId, input.memberId);
  const reason = marshalReasons.find(item => item === input.reason);
  if (!reason) throw new RaceError('Choose a listed incident type.');
  if (input.at > now + 2000 || input.at < race.startsAt) throw new RaceError('Invalid incident time.');
  race.violations.unshift({ event: { id: input.id, teamId: input.teamId, memberId: input.memberId, at: input.at, harness: 'marshal', kind: 'observed' }, reason, decision: 'pending' });
}

function incident(race: Race, id: string) {
  const found = race.violations.find(item => eventKey(item.event) === id);
  if (!found) throw new RaceError('Review item not found.');
  return found;
}

export function dispute(race: Race, id: string, teamId: string | null, now: number) {
  const found = incident(race, id);
  if (teamId !== null && found.event.teamId !== teamId) throw new RaceError('Review item not found.');
  if (found.decision === 'dismissed') throw new RaceError('That incident was already dismissed.');
  found.disputedAt ??= now;
}

// Telemetry that could contradict a marshal: a prompt hook or workspace paired before the moment, or Devin sessions
// readable for the runner. A phone is motion, not prompt, evidence.
export function telemetryCovers(race: Race, teamId: string, memberId: string, at: number) {
  if (race.connections.some(item => item.teamId === teamId && item.path !== 'phone' && item.createdAt <= at && (item.revokedAt === undefined || item.revokedAt > at))) return true;
  return race.devinOrgs[teamId] !== undefined && race.members.some(item => item.id === memberId && item.devinUser !== undefined);
}

export function rule(race: Race, id: string, decision: Exclude<Decision, 'pending'>, mode: PenaltyMode, now: number) {
  const found = incident(race, id);
  if (decision === 'dismissed' && found.disputedAt !== undefined && found.event.harness === 'marshal' &&
    !telemetryCovers(race, found.event.teamId, found.event.memberId, found.event.at)) {
    throw new RaceError('No telemetry covers that moment, so the marshal\'s observation stands.');
  }
  review(race, id, decision, mode, now);
}

export function recordRepoEvent(race: Race, event: RepoEvent) {
  team(race, event.teamId);
  if (event.at < race.startsAt || event.at >= race.endsAt || !inPlay(race, event.at)) return false;
  if (race.repoEvents.some(item => item.id === event.id)) return false;
  race.repoEvents.push(event);
  return true;
}

// Resolves a GitHub delivery to a team by `owner/repo` first, then by owner, and its sender to a bound runner.
export function repoBinding(race: Race, repository: string, login: string | undefined) {
  const full = repository.toLowerCase();
  const owner = full.split('/')[0];
  const teamId = Object.keys(race.githubOwners).find(id => race.githubOwners[id] === full) ?? Object.keys(race.githubOwners).find(id => race.githubOwners[id] === owner);
  if (!teamId) return undefined;
  const member = login ? race.members.find(item => item.teamId === teamId && item.github === login.toLowerCase()) : undefined;
  return { teamId, ...(member ? { memberId: member.id } : {}) };
}

export type Coverage = 'live' | 'paired' | 'opaque';

export function coverage(race: Race, teamId: string): Coverage {
  if (race.activities.some(item => item.teamId === teamId && item.at >= race.startsAt)) return 'live';
  const paired = race.connections.some(item => item.teamId === teamId && item.path !== 'phone' && item.revokedAt === undefined) ||
    (race.devinOrgs[teamId] !== undefined && race.members.some(item => item.teamId === teamId && item.devinUser !== undefined));
  return paired ? 'paired' : 'opaque';
}

export interface FeedItem { at: number; teamId: string; kind: 'handoff' | 'lap' | 'prompt' | 'agent' | 'repo' | 'sanction'; text: string }

// What a spectator may see: facts that have happened. Pending allegations are not facts and are left out.
export function feed(race: Race, now: number, limit = 40): FeedItem[] {
  const at = Math.min(now, race.endsAt);
  const name = new Map(race.members.map(member => [member.id, member.name]));
  const items: FeedItem[] = [];
  for (const leg of race.legs) {
    if (leg.id.startsWith('seed-')) continue;
    if (leg.start <= at) items.push({ at: leg.start, teamId: leg.teamId, kind: 'handoff', text: `${name.get(leg.memberId)} tapped in` });
    if (leg.end !== undefined && leg.end <= at) items.push({ at: leg.end, teamId: leg.teamId, kind: 'handoff', text: `${name.get(leg.memberId)} tapped out` });
  }
  const legs = new Map(race.legs.map(leg => [leg.id, leg]));
  const lapCount: Record<string, number> = {};
  for (const lap of race.timing.laps) {
    const leg = legs.get(lap.legId);
    if (!lap.official || !leg || lap.at > at) continue;
    const count = lapCount[leg.teamId] = (lapCount[leg.teamId] ?? 0) + 1;
    items.push({ at: lap.at, teamId: leg.teamId, kind: 'lap', text: `Lap ${count} · ${name.get(leg.memberId)}` });
  }
  for (const event of race.activities) {
    if (event.kind === 'usage' || event.at > at || event.at < race.startsAt) continue;
    const tool = harnessInfo[event.harness].label;
    items.push({ at: event.at, teamId: event.teamId, kind: event.kind === 'human' ? 'prompt' : 'agent', text: event.kind === 'human' ? `${name.get(event.memberId)} prompted ${tool}` : `${tool} agent finished a turn` });
  }
  for (const event of race.repoEvents) {
    if (event.at > at) continue;
    items.push({ at: event.at, teamId: event.teamId, kind: 'repo', text: event.kind === 'push' ? `Pushed ${event.commits} commit${event.commits === 1 ? '' : 's'}` : 'Opened a pull request' });
  }
  for (const item of race.violations) {
    if (item.appliedAt == null || item.appliedAt > at) continue;
    if (item.applied === 'time') items.push({ at: item.appliedAt, teamId: item.event.teamId, kind: 'sanction', text: `${NEUTRAL_MS / 60_000} minute no-credit hold` });
    else if (item.applied === 'points' && item.decision === 'confirmed') items.push({ at: item.appliedAt, teamId: item.event.teamId, kind: 'sanction', text: `${POINTS_RATE * 100}% deduction confirmed` });
  }
  // The limit is per division, so a board showing one division never loses its events to the other.
  const track = new Map(race.teams.map(team => [team.id, team.track]));
  const kept: Record<string, number> = {};
  return items.sort((a, b) => b.at - a.at).filter(item => (kept[track.get(item.teamId) ?? ''] = (kept[track.get(item.teamId) ?? ''] ?? 0) + 1) <= limit);
}

// The stadium board. It is built field by field so nothing private reaches it by default.
export function publicBoard(race: Race, now: number) {
  const prompts: Record<string, number> = {};
  const tools: Record<string, Set<Harness>> = {};
  const commits: Record<string, number> = {};
  for (const event of race.activities) {
    if (event.at < race.startsAt || event.at >= race.endsAt || !inPlay(race, event.at)) continue;
    if (event.kind === 'human') prompts[event.teamId] = (prompts[event.teamId] ?? 0) + 1;
    (tools[event.teamId] ??= new Set()).add(event.harness);
  }
  for (const item of race.connections) if (item.harness && item.revokedAt === undefined) (tools[item.teamId] ??= new Set()).add(item.harness);
  for (const teamId of Object.keys(race.devinOrgs)) (tools[teamId] ??= new Set()).add('devin');
  for (const event of race.repoEvents) commits[event.teamId] = (commits[event.teamId] ?? 0) + event.commits;
  return {
    mode: race.mode, startsAt: race.startsAt, endsAt: race.endsAt, now, lapMetres: race.timing.metres,
    clock: race.clock ? { state: now >= race.endsAt && race.clock.state === 'running' ? 'finished' as const : race.clock.state, pausedAt: race.clock.state === 'paused' ? race.clock.pauses.at(-1)?.from ?? null : null, note: race.clock.state === 'paused' ? race.clock.pauses.at(-1)?.note ?? null : null }
      : { state: now >= race.endsAt ? 'finished' as const : 'running' as const, pausedAt: null, note: null },
    teams: leaderboard(race, now).map(entry => ({
      id: entry.id, name: entry.name, track: entry.track, build: entry.build, laps: entry.laps.length, metres: entry.metres,
      scoredMetres: entry.scoredMetres, projectScore: entry.projectScore, deduction: entry.deduction, score: entry.score,
      runner: entry.runner?.name ?? null, status: entry.status, speed: entry.speed,
      holdUntil: race.violations.reduce((until, item) => item.event.teamId === entry.id && item.applied === 'time' && item.appliedAt != null &&
        item.appliedAt <= now && item.appliedAt + NEUTRAL_MS > now ? Math.max(until, item.appliedAt + NEUTRAL_MS) : until, 0) || null,
      prompts: prompts[entry.id] ?? 0, commits: commits[entry.id] ?? 0,
      harnesses: [...(tools[entry.id] ?? [])].map(item => harnessInfo[item].label), coverage: coverage(race, entry.id),
    })),
    feed: feed(race, now),
  };
}

export type PublicBoard = ReturnType<typeof publicBoard>;

// What the check-in desk sees. Hashes stay on the server.
export function deskView(race: Race, now: number) {
  return {
    checkIns: race.checkIns, devinOrgs: race.devinOrgs, githubOwners: race.githubOwners, handoffZone: race.handoffZone ?? null,
    pairings: race.pairings.filter(item => item.expires > now).map(({ teamId, memberId, harness, path, expires }) => ({ teamId, memberId, harness, path, expires })),
    connections: race.connections.map(({ id, teamId, memberId, harness, path, label, createdAt, revokedAt }) => ({
      id, teamId, memberId, harness, path, label, createdAt, revokedAt,
      lastEventAt: harness ? race.activities.findLast(event => event.memberId === memberId && event.harness === harness)?.at ?? null : null,
    })),
    coverage: Object.fromEntries(race.teams.map(item => [item.id, coverage(race, item.id)])),
    repoEvents: race.repoEvents.slice(-30).reverse(),
  };
}

export type DeskView = ReturnType<typeof deskView>;
