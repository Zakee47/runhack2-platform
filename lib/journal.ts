import { appendFileSync, closeSync, existsSync, fdatasyncSync, openSync, readFileSync, truncateSync } from 'node:fs';
import { recordChipRead, setTrackingMode } from './laps.ts';
import type { TrackingMode } from './laps.ts';
import { harnesses, ingest, inPlay, RaceError, recordSample } from './race.ts';
import type { Activity, ConnectionPath, Decision, Fix, Harness, PenaltyMode, Race, RepoEvent, Track } from './race.ts';
import {
  addTeam, checkIn, clock, createRaceDay, dispute, fileIncident, handoff, issuePairing, linkTeam, recordRepoEvent, redeemPairing,
  revokeConnection, rule, setRunner,
} from './raceday.ts';
import type { Handoff, RaceDayConfig } from './raceday.ts';

// Every change to a live race is one of these. `at` is the server's clock when it was accepted; replaying the
// commands in order with the same clock rebuilds the race, so no rule may read the wall clock itself.
export type Command = { at: number } & (
  | { type: 'team.add'; team: { id: string; name: string; track: Track; build?: string; runners: string[] } }
  | { type: 'runner.set'; memberId: string; name?: string; github?: string | null; devinUser?: string | null }
  | { type: 'team.link'; teamId: string; devinOrg?: string | null; githubOwner?: string | null }
  | { type: 'checkin'; memberId: string; present: boolean }
  | { type: 'pairing.issue'; codeHash: string; teamId: string; memberId: string; harness: Harness | null; path: ConnectionPath; label?: string }
  | { type: 'pairing.redeem'; codeHash: string; tokenHash: string; id: string; device?: 'phone' | 'tool' }
  | { type: 'connection.revoke'; id: string }
  | { type: 'handoff'; event: Handoff }
  | { type: 'sample'; teamId: string; memberId: string; fix: Fix }
  | { type: 'activity'; event: Activity }
  | { type: 'chip'; read: { readerId: string; tagId: string; at: number }; readerId: string; tags: Record<string, string> }
  | { type: 'tracking.mode'; mode: TrackingMode }
  | { type: 'review'; id: string; decision: Exclude<Decision, 'pending'>; mode: PenaltyMode }
  | { type: 'incident'; id: string; teamId: string; memberId: string; reason: string; observedAt: number }
  | { type: 'dispute'; id: string; teamId: string | null }
  | { type: 'score'; teamId: string; score: number }
  | { type: 'repo'; event: RepoEvent }
  | { type: 'clock'; action: 'start' | 'pause' | 'resume' | 'finish'; note?: string }
);

export function apply(race: Race, command: Command): unknown {
  const now = command.at;
  switch (command.type) {
    case 'team.add': return addTeam(race, command.team);
    case 'runner.set': return setRunner(race, command.memberId, command);
    case 'team.link': return linkTeam(race, command.teamId, command);
    case 'checkin': return checkIn(race, command.memberId, command.present, now);
    case 'pairing.issue': return issuePairing(race, command, command.codeHash, now);
    case 'pairing.redeem': return redeemPairing(race, command.codeHash, command.tokenHash, command.id, now, command.device);
    case 'connection.revoke': return revokeConnection(race, command.id, now);
    case 'handoff': return handoff(race, command.event, now);
    case 'sample':
      if (typeof command.fix !== 'object' || command.fix === null) throw new RaceError('A live race accepts phone fixes only.');
      return recordSample(race, command.teamId, command.memberId, command.fix, now);
    case 'activity': return ingest(race, command.event, now);
    case 'chip':
      if (!inPlay(race, command.read.at)) return 'ignored';
      return recordChipRead(race, command.read, { readerId: command.readerId, tags: new Map(Object.entries(command.tags)) }, now);
    case 'tracking.mode': return setTrackingMode(race.timing, command.mode, now);
    case 'review': return rule(race, command.id, command.decision, command.mode, now);
    case 'incident': return fileIncident(race, { id: command.id, teamId: command.teamId, memberId: command.memberId, reason: command.reason, at: command.observedAt }, now);
    case 'dispute': return dispute(race, command.id, command.teamId, now);
    case 'score': {
      const team = race.teams.find(item => item.id === command.teamId);
      if (!team) throw new RaceError('Team not found.');
      if (!Number.isFinite(command.score) || command.score < 0 || command.score > 100) throw new RaceError('Invalid judged score.');
      team.projectScore = command.score;
      return;
    }
    case 'repo': return recordRepoEvent(race, command.event);
    case 'clock': return clock(race, command.action, now, command.note);
  }
}

// An activity is rebuilt from its known fields, so whatever else a harness sent (prompt text, paths) is dropped
// before it can reach memory or disk.
export function metadata(event: Activity): Activity {
  if (!harnesses.includes(event.harness) || (event.kind !== 'human' && event.kind !== 'autonomous' && event.kind !== 'usage')) throw new RaceError('Unsupported activity.');
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? { value } : undefined;
  const input = count(event.inputTokens), output = count(event.outputTokens);
  if (typeof event.id !== 'string' || !event.id || event.id.length > 180 || typeof event.at !== 'number' || !Number.isFinite(event.at)) throw new RaceError('Invalid activity.');
  return {
    id: event.id, teamId: String(event.teamId), memberId: String(event.memberId), at: event.at, harness: event.harness, kind: event.kind,
    ...(input ? { inputTokens: input.value } : {}), ...(output ? { outputTokens: output.value } : {}),
  };
}

export interface Journal { race: Race; commit(command: Command): unknown; entries: number; skipped: number }

// An append-only file: line one is the race configuration, each later line is one accepted command.
// A command is applied first, so a rejected one is never written, then written and flushed before the caller answers.
// Motion samples are written without a flush: at one per runner per second a flush each would stall the server,
// and a lost final second of motion cannot change a ruling.
export function openJournal(path: string, id: string, config: RaceDayConfig): Journal {
  let header = config;
  const commands: Command[] = [];
  let skipped = 0;
  let lateGates: RaceDayConfig['gates'];
  const open = JSON.stringify({ type: 'race.open', config }) + '\n';
  if (existsSync(path)) {
    const raw = readFileSync(path);
    // A crash mid-write leaves a final line with no newline. It is cut off so the next record starts on its own line.
    const whole = raw.lastIndexOf(10) + 1;
    if (whole < raw.length) {
      truncateSync(path, whole);
      skipped++;
      // Nothing but a torn header: the race never opened, so it opens now with the current configuration.
      if (whole === 0) appendFileSync(path, open);
    }
    const lines = raw.subarray(0, whole).toString('utf8').split('\n').filter(Boolean);
    lines.forEach((line, index) => {
      try {
        const parsed = JSON.parse(line) as Command | { type: 'race.open'; config: RaceDayConfig } | { type: 'race.gates'; gates: NonNullable<RaceDayConfig['gates']> };
        if (parsed.type === 'race.gates') lateGates = parsed.gates;
        else if (index === 0 && parsed.type === 'race.open') header = parsed.config;
        else if (parsed.type !== 'race.open') commands.push(parsed);
      } catch (error) {
        // A complete line that does not parse is corruption and must not be guessed at.
        throw new Error(`Journal line ${index + 1} is unreadable.`, { cause: error });
      }
    });
  } else appendFileSync(path, open, { mode: 0o600 });
  const race = createRaceDay(id, header);
  // Gates surveyed after the race was opened are picked up on restart and journalled, so later restarts replay the
  // same laps whatever the environment says. Lap timing stays as the desk last set it.
  const adopted = !header.gates && !lateGates ? config.gates : undefined;
  if (lateGates ?? adopted) race.timing.gates = (lateGates ?? adopted)!;
  for (const command of commands) {
    try { apply(race, command); }
    catch (error) {
      if (!(error instanceof RaceError)) throw error;
      skipped++;
    }
  }
  const fd = openSync(path, 'a', 0o600);
  process.once('exit', () => closeSync(fd));
  if (adopted) {
    appendFileSync(fd, JSON.stringify({ type: 'race.gates', gates: adopted }) + '\n');
    fdatasyncSync(fd);
  }
  const journal: Journal = {
    race, entries: commands.length, skipped,
    commit(input) {
      const command = input.type === 'activity' ? { ...input, event: metadata(input.event) } : input;
      const result = apply(race, command);
      appendFileSync(fd, JSON.stringify(command) + '\n');
      if (command.type !== 'sample') fdatasyncSync(fd);
      journal.entries++;
      return result;
    },
  };
  return journal;
}
