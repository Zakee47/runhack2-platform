import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createRace, RaceError } from './race';
import type { Race } from './race';
import { browserOrigin } from './origin';

const host = globalThis as typeof globalThis & { runhackRaces?: Map<string, Race> };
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

export function sharedRace() {
  if (process.env.RUNHACK_SHARED_DEMO !== '1') throw new RaceError('Shared connector testing is disabled.');
  return get('shared');
}

export function browserRace(request: NextRequest) {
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
