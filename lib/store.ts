import { randomUUID, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { openJournal } from './journal';
import type { Command, Journal } from './journal';
import { createRace, ingest, RaceError } from './race';
import type { Activity, Connection, Race } from './race';
import { connectionByToken, hashSecret } from './raceday';
import { browserOrigin } from './origin';

const host = globalThis as typeof globalThis & { runhackRaces?: Map<string, Race>; runhackJournal?: Journal };
const races = host.runhackRaces ??= new Map<string, Race>();
const cookie = 'runhack-demo';

function get(id: string) {
  let race = races.get(id);
  if (!race) {
    const now = Date.now();
    for (const [key, existing] of races) if (existing.endsAt + 60 * 60_000 < now) races.delete(key);
    if (races.size >= 60) throw new RaceError('Preview is at capacity. Try again later.');
    race = createRace(id, now);
    if (process.env.RUNHACK_PHONE_GATES) {
      const gates = JSON.parse(process.env.RUNHACK_PHONE_GATES) as unknown;
      if (!Array.isArray(gates) || gates.length < 3 || gates.length > 12) throw new RaceError('Invalid phone course configuration.');
      race.timing.gates = gates.map(gate => {
        if (!Array.isArray(gate) || gate.length !== 2) throw new RaceError('Invalid phone checkpoint.');
        return { lat: number(gate[0], 'checkpoint latitude', -90, 90), lng: number(gate[1], 'checkpoint longitude', -180, 180) };
      });
    }
    const lapMetres = process.env.RUNHACK_LAP_METRES;
    if (lapMetres !== undefined) race.timing.metres = number(Number(lapMetres), 'course length', 100, 5000);
    races.set(id, race);
  }
  return race;
}

export function chipSimulationEnabled() {
  return !process.env.RUNHACK_RFID_TOKEN;
}

export function raceMode() {
  return process.env.RUNHACK_RACE === '1';
}

function coordinates(raw: string, label: string, count: number) {
  const values = raw.split(',').map(Number);
  if (values.length !== count || values.some(value => !Number.isFinite(value))) throw new RaceError(`Invalid ${label}.`);
  return values;
}

// The live race: one long-lived server process and one journal file. It fails closed when half configured.
export function journal() {
  if (host.runhackJournal) return host.runhackJournal;
  const startsAt = Date.parse(process.env.RUNHACK_RACE_START ?? '');
  const path = process.env.RUNHACK_JOURNAL;
  if (!Number.isFinite(startsAt) || !path || (process.env.RUNHACK_ORGANIZER_TOKEN ?? '').length < 24) {
    throw new RaceError('Race mode needs RUNHACK_RACE_START, RUNHACK_JOURNAL and a RUNHACK_ORGANIZER_TOKEN of 24 characters or more.');
  }
  const gates = process.env.RUNHACK_PHONE_GATES ? (JSON.parse(process.env.RUNHACK_PHONE_GATES) as [number, number][]).map(([lat, lng]) => ({ lat, lng })) : undefined;
  const zone = process.env.RUNHACK_HANDOFF_ZONE ? coordinates(process.env.RUNHACK_HANDOFF_ZONE, 'handoff zone', 3) : undefined;
  return host.runhackJournal = openJournal(path, 'race-day', {
    startsAt, ...(gates ? { gates } : {}), ...(zone ? { zone: { lat: zone[0], lng: zone[1], radius: zone[2] } } : {}),
    ...(process.env.RUNHACK_LAP_METRES ? { lapMetres: number(Number(process.env.RUNHACK_LAP_METRES), 'course length', 100, 5000) } : {}),
  });
}

export function commit(command: Command) {
  return journal().commit(command);
}

// Records agent activity: journalled in a live race, in memory in the rehearsal.
export function record(race: Race, event: Activity, now: number) {
  return raceMode() ? commit({ at: now, type: 'activity', event }) as boolean : ingest(race, event, now);
}

export type Role = { role: 'organizer' } | { role: 'runner'; connection: Connection } | { role: 'public' };
export const organizerCookie = 'runhack-organizer';
export const runnerCookie = 'runhack-runner';

export function organizerProof() {
  return hashSecret(`organizer:${process.env.RUNHACK_ORGANIZER_TOKEN}`);
}

export function roleOf(request: NextRequest): Role {
  if (!raceMode()) return { role: 'organizer' };
  const proof = request.cookies.get(organizerCookie)?.value;
  if (proof && proof.length === 64 && timingSafeEqual(Buffer.from(proof), Buffer.from(organizerProof()))) return { role: 'organizer' };
  const connection = connectionByToken(journal().race, request.cookies.get(runnerCookie)?.value);
  return connection?.path === 'phone' ? { role: 'runner', connection } : { role: 'public' };
}

export function secureCookie(request: NextRequest) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: browserOrigin(request.headers, new URL(request.url)).startsWith('https:'), path: '/', maxAge: 24 * 60 * 60 };
}

export function sharedRace() {
  if (raceMode()) return journal().race;
  if (process.env.RUNHACK_SHARED_DEMO !== '1') throw new RaceError('Shared connector testing is disabled.');
  return get('shared');
}

export function browserRace(request: NextRequest) {
  if (raceMode()) return { race: journal().race, newId: null };
  if (process.env.RUNHACK_SHARED_DEMO === '1') return { race: sharedRace(), newId: null };
  const old = request.cookies.get(cookie)?.value;
  if (old && /^[a-f0-9-]{36}$/.test(old) && races.has(old)) return { race: get(old), newId: null };
  const id = randomUUID();
  return { race: get(id), newId: id };
}

export function raceResponse(data: unknown, request: NextRequest, id: string | null) {
  const response = NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
  if (id) response.cookies.set(cookie, id, { httpOnly: true, sameSite: 'lax', secure: browserOrigin(request.headers, new URL(request.url)).startsWith('https:'), path: '/', maxAge: 6 * 60 * 60 });
  return response;
}

export async function body(request: NextRequest) {
  if (Number(request.headers.get('content-length')) > 16_384) throw new RaceError('Request too large.');
  const raw = await request.text();
  if (raw.length > 16_384) throw new RaceError('Request too large.');
  let result: unknown;
  try { result = JSON.parse(raw); } catch { throw new RaceError('Expected a JSON request.'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new RaceError('Expected a JSON object.');
  return result as Record<string, unknown>;
}

export function string(value: unknown, label: string, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new RaceError(`Invalid ${label}.`);
  return value.trim();
}

export function number(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new RaceError(`Invalid ${label}.`);
  return value;
}

export function failure(error: unknown) {
  if (error instanceof RaceError) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ error: 'Unable to complete the request.' }, { status: 500 });
}
