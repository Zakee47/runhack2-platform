import { randomInt, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { browserOrigin } from '../../../lib/origin';
import { setTrackingMode, simulateChipLap, trackingModes } from '../../../lib/laps';
import { endLeg, harnesses, ingestSimulated, openExchange, RaceError, recordSample, review, simulateStravaLeg, snapshot, startLeg, tracks } from '../../../lib/race';
import type { ConnectionPath, Race } from '../../../lib/race';
import { deskView, hashSecret, publicBoard } from '../../../lib/raceday';
import { body, browserRace, chipSimulationEnabled, commit, failure, journal, number, raceMode, raceResponse, roleOf, string } from '../../../lib/store';
import type { Role } from '../../../lib/store';

export const dynamic = 'force-dynamic';

// What each viewer may see. The public and a runner never receive handoff codes, other teams' review items or
// anything the check-in desk holds; a runner also sees their own team's review items so they can dispute one.
function view(race: Race, who: Role, now: number, extra: object = {}) {
  const full = snapshot(race, now, chipSimulationEnabled() && !raceMode());
  const organizer = who.role === 'organizer';
  const teamId = who.role === 'runner' ? who.connection.teamId : null;
  return {
    ...full,
    teams: full.teams.map(team => ({ ...team, runner: team.runner && { id: team.runner.id, teamId: team.runner.teamId, name: team.runner.name } })),
    violations: organizer ? full.violations : full.violations.filter(item => item.event.teamId === teamId),
    exchanges: organizer ? full.exchanges : {},
    stravaSyncs: organizer ? full.stravaSyncs : [],
    members: full.members.map(({ id, teamId, name }) => ({ id, teamId, name })),
    raceDay: {
      mode: race.mode, role: who.role, board: publicBoard(race, now),
      me: who.role === 'runner' ? { teamId: who.connection.teamId, memberId: who.connection.memberId } : null,
      desk: organizer ? { ...deskView(race, now), members: race.members, ...(raceMode() ? { journal: { entries: journal().entries, skipped: journal().skipped } } : {}) } : null,
      ...extra,
    },
  };
}

export type RaceView = ReturnType<typeof view>;

export function GET(request: NextRequest) {
  try {
    const { race, newId } = browserRace(request);
    return raceResponse(view(race, roleOf(request), Date.now()), request, newId);
  } catch (error) { return failure(error); }
}

const pairingCode = () => Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');

// Race-day actions. Each one is a journalled command; a runner's phone may only act as its own runner.
function raceDay(race: Race, who: Role, input: Record<string, unknown>, now: number, origin: string): object {
  const organizer = who.role === 'organizer';
  const self = who.role === 'runner' ? who.connection : null;
  const need = (allowed: boolean) => { if (!allowed) throw new RaceError(self ? 'Ask a marshal to do that.' : 'Sign in first.'); };
  const runner = () => {
    const teamId = string(input.teamId, 'team'), memberId = string(input.memberId, 'member');
    need(organizer || (self?.teamId === teamId && self.memberId === memberId));
    return { teamId, memberId };
  };
  switch (input.action) {
    case 'handoff': {
      const { teamId, memberId } = runner();
      if (input.direction !== 'in' && input.direction !== 'out') throw new RaceError('Invalid handoff.');
      const fix = input.lat === undefined ? undefined : {
        at: number(input.at, 'timestamp', race.startsAt, now + 2000), lat: number(input.lat, 'latitude', -90, 90),
        lng: number(input.lng, 'longitude', -180, 180), accuracy: number(input.accuracy, 'accuracy', 0, 10_000),
      };
      commit({ at: now, type: 'handoff', event: { id: randomUUID(), teamId, memberId, action: input.direction, method: organizer ? 'marshal' : 'geofence', ...(fix ? { fix } : {}) } });
      return {};
    }
    case 'sample': {
      const { teamId, memberId } = runner();
      commit({ at: now, type: 'sample', teamId, memberId, fix: {
        at: number(input.at, 'timestamp', race.startsAt, now + 2000), lat: number(input.lat, 'latitude', -90, 90),
        lng: number(input.lng, 'longitude', -180, 180), accuracy: number(input.accuracy, 'accuracy', 0, 10_000),
        ...(input.speed == null ? {} : { speed: number(input.speed, 'speed', 0, 9) }),
        ...(input.motion == null ? {} : { motion: number(input.motion, 'acceleration', 0, 100) }),
      } });
      return {};
    }
    case 'dispute':
      need(organizer || self !== null);
      commit({ at: now, type: 'dispute', id: string(input.id, 'incident', 500), teamId: self?.teamId ?? null });
      return {};
  }
  need(organizer);
  switch (input.action) {
    case 'team-add': {
      const track = tracks.find(item => item === input.track);
      if (!track || !Array.isArray(input.runners)) throw new RaceError('Invalid team.');
      commit({ at: now, type: 'team.add', team: { id: string(input.id, 'team ID', 40), name: string(input.name, 'team name', 60), track, build: typeof input.build === 'string' ? input.build : '', runners: input.runners.map(name => string(name, 'runner name', 60)) } });
      return {};
    }
    case 'runner-set': {
      const handle = (value: unknown) => value === undefined ? undefined : value === null || value === '' ? null : string(value, 'handle', 120);
      commit({ at: now, type: 'runner.set', memberId: string(input.memberId, 'member'), ...(input.name === undefined ? {} : { name: string(input.name, 'runner name', 60) }), github: handle(input.github), devinUser: handle(input.devinUser) });
      return {};
    }
    case 'team-link': {
      const value = (item: unknown) => item === undefined ? undefined : item === null || item === '' ? null : string(item, 'link', 140);
      commit({ at: now, type: 'team.link', teamId: string(input.teamId, 'team'), devinOrg: value(input.devinOrg), githubOwner: value(input.githubOwner) });
      return {};
    }
    case 'checkin':
      commit({ at: now, type: 'checkin', memberId: string(input.memberId, 'member'), present: input.present !== false });
      return {};
    case 'pair': {
      const path = (['hook', 'workspace', 'phone'] as ConnectionPath[]).find(item => item === input.path);
      const harness = path === 'phone' ? null : harnesses.find(item => item === input.harness);
      if (!path || harness === undefined) throw new RaceError('Choose how this runner connects.');
      const code = pairingCode();
      commit({ at: now, type: 'pairing.issue', codeHash: hashSecret(code), teamId: string(input.teamId, 'team'), memberId: string(input.memberId, 'member'), harness, path, ...(typeof input.label === 'string' && input.label ? { label: input.label } : {}) });
      // Shown once to the desk and never stored: the journal and the race keep only its hash.
      return { pairing: { memberId: input.memberId, code, command: path === 'phone' ? null : `curl -fsSL ${origin}/api/connect/${code} | sh` } };
    }
    case 'revoke':
      commit({ at: now, type: 'connection.revoke', id: string(input.id, 'connection') });
      return {};
    case 'incident':
      commit({ at: now, type: 'incident', id: randomUUID(), teamId: string(input.teamId, 'team'), memberId: string(input.memberId, 'member'), reason: string(input.reason, 'incident type'), observedAt: input.at === undefined ? now : number(input.at, 'incident time', race.startsAt, now) });
      return {};
    case 'review':
      if ((input.mode !== 'points' && input.mode !== 'time') || (input.decision !== 'confirmed' && input.decision !== 'dismissed')) throw new RaceError('Invalid review.');
      commit({ at: now, type: 'review', id: string(input.id, 'incident', 500), decision: input.decision, mode: input.mode });
      return {};
    case 'judged-score':
      commit({ at: now, type: 'score', teamId: string(input.teamId, 'team'), score: number(input.score, 'judged score', 0, 100) });
      return {};
    case 'clock':
      if (input.do !== 'start' && input.do !== 'pause' && input.do !== 'resume' && input.do !== 'finish') throw new RaceError('Invalid clock action.');
      commit({ at: now, type: 'clock', action: input.do, ...(typeof input.note === 'string' && input.note ? { note: input.note } : {}) });
      return {};
    case 'tracking-mode': {
      const mode = trackingModes.find(item => item === input.mode);
      if (!mode) throw new RaceError('Invalid tracking mode.');
      if (mode !== 'rfid' && !race.timing.gates.length) throw new RaceError('Phone lap timing needs the course gates. Set RUNHACK_PHONE_GATES and restart.');
      commit({ at: now, type: 'tracking.mode', mode });
      return {};
    }
    default:
      // Simulated runners, chips, agents and Strava legs, and handoff codes, exist only in the rehearsal (demoOnly).
      throw new RaceError('That action is only available in the rehearsal.');
  }
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== browserOrigin(request.headers, new URL(request.url))) {
    return NextResponse.json({ error: 'Use the Run Hack dashboard to send this request.' }, { status: 403 });
  }
  try {
    const input = await body(request);
    const { race, newId } = browserRace(request);
    const now = Date.now();
    const who = roleOf(request);
    if (raceMode()) return raceResponse(view(race, who, now, raceDay(race, who, input, now, browserOrigin(request.headers, new URL(request.url)))), request, newId);
    const demoOnly = input.action;
    switch (demoOnly) {
      case 'exchange':
        openExchange(race, string(input.teamId, 'team'), String(randomInt(100000, 1000000)), now);
        break;
      case 'start':
        startLeg(race, string(input.teamId, 'team'), string(input.memberId, 'member'), string(input.code, 'code', 6), randomUUID(), now);
        break;
      case 'end':
        endLeg(race, string(input.teamId, 'team'), string(input.memberId, 'member'), now);
        break;
      case 'sample': {
        const sample = input.simulatedSpeed === undefined ? {
          at: number(input.at, 'timestamp', race.startsAt, now + 2000),
          lat: number(input.lat, 'latitude', -90, 90), lng: number(input.lng, 'longitude', -180, 180),
          accuracy: number(input.accuracy, 'accuracy', 0, 10_000),
          speed: input.speed == null ? undefined : number(input.speed, 'speed', 0, 9),
          motion: input.motion == null ? undefined : number(input.motion, 'acceleration', 0, 100),
        } : number(input.simulatedSpeed, 'simulation speed', 0, 9);
        recordSample(race, string(input.teamId, 'team'), string(input.memberId, 'member'), sample, now);
        break;
      }
      case 'simulate-agent':
        if (input.kind !== 'human' && input.kind !== 'autonomous') throw new RaceError('Invalid activity.');
        ingestSimulated(race, {
          id: randomUUID(), teamId: string(input.teamId, 'team'), memberId: string(input.memberId, 'member'), at: now,
          harness: 'devin', kind: input.kind, ...(input.kind === 'autonomous' ? { inputTokens: 1250, outputTokens: 415 } : {}),
        }, now);
        break;
      case 'tracking-mode': {
        const mode = trackingModes.find(mode => mode === input.mode);
        if (!mode) throw new RaceError('Invalid tracking mode.');
        setTrackingMode(race.timing, mode, now);
        break;
      }
      case 'simulate-chip':
        if (!chipSimulationEnabled()) throw new RaceError('The chip simulator is disabled when an RFID reader is configured.');
        simulateChipLap(race, string(input.teamId, 'team'), now);
        break;
      case 'review':
        if ((input.mode !== 'points' && input.mode !== 'time') || (input.decision !== 'confirmed' && input.decision !== 'dismissed')) throw new RaceError('Invalid review.');
        review(race, string(input.id, 'incident', 500), input.decision, input.mode, now);
        break;
      case 'judged-score': {
        const team = race.teams.find(item => item.id === input.teamId);
        if (!team) throw new RaceError('Team not found.');
        team.projectScore = number(input.score, 'judged score', 0, 100);
        break;
      }
      case 'strava-link': {
        const team = race.teams.find(item => item.id === input.teamId);
        if (!team) throw new RaceError('Team not found.');
        const link = string(input.url, 'activity URL', 500);
        if (!/^https:\/\/(?:www\.)?strava\.com\/activities\/\d+\/?$/.test(link)) throw new RaceError('Use a full HTTPS Strava activity link.');
        team.strava = link;
        break;
      }
      case 'simulateStravaLeg':
        simulateStravaLeg(race, string(input.teamId, 'team'), string(input.memberId, 'member'), now, {
          legId: input.legId === undefined ? undefined : string(input.legId, 'leg'),
          distanceMetres: input.distanceMetres === undefined ? undefined : number(input.distanceMetres, 'distance', 0, 200_000),
          movingTimeSec: input.movingTimeSec === undefined ? undefined : number(input.movingTimeSec, 'moving time', 0, 86_400),
        });
        break;
      default:
        throw new RaceError('Unknown action.');
    }
    return raceResponse(view(race, who, now), request, newId);
  } catch (error) { return failure(error); }
}
