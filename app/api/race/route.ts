import { randomInt, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { browserOrigin } from '../../../lib/origin';
import { setTrackingMode, simulateChipLap, trackingModes } from '../../../lib/laps';
import { endLeg, ingest, openExchange, RaceError, recordSample, review, simulateStravaLeg, snapshot, startLeg } from '../../../lib/race';
import { body, browserRace, chipSimulationEnabled, failure, number, raceResponse, string } from '../../../lib/store';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  try {
    const { race, newId } = browserRace(request);
    return raceResponse(snapshot(race, Date.now(), chipSimulationEnabled()), request, newId);
  } catch (error) { return failure(error); }
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== browserOrigin(request.headers, new URL(request.url))) {
    return NextResponse.json({ error: 'Use the Run Hack dashboard to send this request.' }, { status: 403 });
  }
  try {
    const input = await body(request);
    const { race, newId } = browserRace(request);
    const now = Date.now();
    switch (input.action) {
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
        ingest(race, {
          id: randomUUID(), teamId: string(input.teamId, 'team'), memberId: string(input.memberId, 'member'), at: now,
          harness: 'devin', kind: input.kind, ...(input.kind === 'autonomous' ? { inputTokens: 1250, outputTokens: 415 } : {}),
        }, now);
        break;
      case 'penalty-mode':
        if (input.mode !== 'points' && input.mode !== 'time') throw new RaceError('Invalid penalty mode.');
        race.penaltyMode = input.mode;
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
    return raceResponse(snapshot(race, now, chipSimulationEnabled()), request, newId);
  } catch (error) { return failure(error); }
}
