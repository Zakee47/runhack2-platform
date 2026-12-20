import { activeLeg, RaceError } from './race.ts';
import type { Fix, Leg, Race } from './race.ts';

export const trackingModes = ['phone-only', 'rfid', 'hybrid'] as const;
export type TrackingMode = typeof trackingModes[number];
type Source = 'phone' | 'rfid';
type Point = Pick<Fix, 'lat' | 'lng'>;
export interface Lap {
  id: number;
  legId: string;
  startedAt: number;
  creditStartedAt: number;
  at: number;
  source: Source;
  official: boolean;
  mode: TrackingMode;
  period: number;
  simulated: boolean;
}
interface Progress { enteredAt: number; lastInsideAt: number; next: number; insideFinish: boolean }
export interface Timing {
  mode: TrackingMode;
  period: number;
  changedAt: number;
  metres: number;
  readonly minLapMs: number;
  gates: Point[];
  laps: Lap[];
  phone: Map<string, Progress>;
  chip: Map<string, { at: number; lastRead: number; simulated: boolean }>;
}

export const demoFinishReader = 'demo-finish';
const MATCH_MS = 15_000;
const GATE_RADIUS_METRES = 25;

export function createTiming(): Timing {
  return {
    mode: 'phone-only', period: 0, changedAt: 0, metres: 400, laps: [], phone: new Map(), chip: new Map(),
    get minLapMs() { return Math.ceil(this.metres * 45_000 / 400); },
    gates: [{ lat: 37.77, lng: -122.45 }, { lat: 37.7709, lng: -122.45 },
      { lat: 37.7709, lng: -122.44886 }, { lat: 37.77, lng: -122.44886 }],
  };
}

export function setTrackingMode(timing: Timing, mode: TrackingMode, now: number) {
  if (timing.mode === mode) return;
  timing.mode = mode;
  timing.period++;
  timing.changedAt = now;
  timing.phone.clear();
  timing.chip.clear();
}

export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function addLap(timing: Timing, leg: Leg, source: Source, startedAt: number, at: number, simulated: boolean, creditStartedAt = startedAt) {
  timing.laps.push({
    id: timing.laps.length + 1, legId: leg.id, startedAt, creditStartedAt, at, source, simulated,
    official: source === 'rfid' || timing.mode === 'phone-only', mode: timing.mode, period: timing.period,
  });
}

export function phoneCheckpoint(race: Race, leg: Leg, fix: Fix) {
  const timing = race.timing;
  if (timing.mode === 'rfid' || fix.at < timing.changedAt || fix.at >= race.endsAt || fix.accuracy > 15) return;
  const gate = timing.gates.findIndex(point => distance(point, fix) + fix.accuracy <= GATE_RADIUS_METRES);
  const progress = timing.phone.get(leg.id);
  if (gate === 0) {
    if (progress?.insideFinish) {
      progress.lastInsideAt = fix.at;
      return;
    }
    if (progress?.next === timing.gates.length && fix.at - progress.enteredAt >= timing.minLapMs) {
      addLap(timing, leg, 'phone', progress.enteredAt, fix.at, false, progress.lastInsideAt);
    }
    timing.phone.set(leg.id, { enteredAt: fix.at, lastInsideAt: fix.at, next: 1, insideFinish: true });
  } else if (progress) {
    if (gate > 0 || distance(timing.gates[0], fix) - fix.accuracy > GATE_RADIUS_METRES) progress.insideFinish = false;
    if (gate === progress.next) progress.next++;
    else if (gate > progress.next) timing.phone.delete(leg.id);
  }
}

export function recordChipRead(
  race: Race, read: { readerId: string; tagId: string; at: number },
  enrollment: { readerId: string; tags: ReadonlyMap<string, string>; simulated?: boolean }, now: number,
) {
  const timing = race.timing;
  if (read.readerId !== enrollment.readerId) throw new RaceError('Unknown finish reader.');
  const member = race.members.find(item => item.id === enrollment.tags.get(read.tagId));
  if (!member) throw new RaceError('Unknown chip tag.');
  const leg = activeLeg(race, member.teamId, read.at);
  if (timing.mode === 'phone-only' || !leg || leg.memberId !== member.id ||
      read.at < Math.max(race.startsAt, timing.changedAt) || read.at >= race.endsAt || read.at > now ||
      !Number.isSafeInteger(read.at)) return 'ignored';
  const previous = timing.chip.get(leg.id);
  const simulated = enrollment.simulated ?? false;
  if (previous) {
    if (read.at <= previous.lastRead || previous.simulated !== simulated) return 'ignored';
    const sinceRead = read.at - previous.lastRead;
    previous.lastRead = read.at;
    if (sinceRead < 3_000 || read.at - previous.at < timing.minLapMs) return 'ignored';
    addLap(timing, leg, 'rfid', previous.at, read.at, simulated);
  }
  timing.chip.set(leg.id, { at: read.at, lastRead: read.at, simulated });
  return previous ? 'lap' : 'armed';
}

export function simulateChipLap(race: Race, teamId: string, now: number) {
  if (race.timing.mode === 'phone-only' || now >= race.endsAt) throw new RaceError('Chip timing is not active.');
  const leg = activeLeg(race, teamId, now);
  if (!leg) throw new RaceError('Check in a runner before simulating a chip lap.');
  const enrollment = { readerId: demoFinishReader, tags: new Map([[leg.memberId, leg.memberId]]), simulated: true };
  const read = (at: number) => recordChipRead(race, { readerId: demoFinishReader, tagId: leg.memberId, at }, enrollment, now);
  const previous = race.timing.chip.get(leg.id);
  const start = Math.max(leg.start, race.timing.changedAt);
  if (!previous && now - start >= race.timing.minLapMs) read(start);
  const state = race.timing.chip.get(leg.id);
  if (state && now - state.at < race.timing.minLapMs) throw new RaceError('The minimum lap time has not elapsed.');
  return read(now);
}

export function lapDisagreements(timing: Timing, legs: readonly Leg[], now: number, cutoff: number) {
  const legsById = new Map(legs.map(leg => [leg.id, leg]));
  const laps = timing.laps.filter(lap => lap.mode === 'hybrid' && lap.at <= now && lap.at < (legsById.get(lap.legId)?.end ?? cutoff));
  const phone = laps.filter(lap => lap.source === 'phone');
  const matched = new Set<number>();
  for (const chip of laps.filter(lap => lap.source === 'rfid').sort((a, b) => a.at - b.at)) {
    const match = phone.filter(lap => lap.legId === chip.legId && lap.period === chip.period && !matched.has(lap.id))
      .sort((a, b) => Math.abs(a.at - chip.at) - Math.abs(b.at - chip.at))[0];
    if (match && Math.abs(match.at - chip.at) <= MATCH_MS) {
      matched.add(match.id);
      matched.add(chip.id);
    }
  }
  return laps.flatMap(lap => {
    const leg = legsById.get(lap.legId);
    if (!leg || matched.has(lap.id) || now < Math.min(lap.at + MATCH_MS, leg.end ?? cutoff)) return [];
    return [{ ...lap, teamId: leg.teamId }];
  });
}
