import { matchesBearer } from './bearer.ts';
import { activeLeg, modelHarnesses, motionAt, inPlay } from './race.ts';
import type { Harness, Motion, Race } from './race.ts';

interface Binding { token: string; teamId: string; memberId: string; harness?: Harness }

export function binding(headers: Headers, raw: string | undefined) {
  const auth = headers.get('authorization');
  const apiKey = headers.get('x-api-key');
  if (!auth && !apiKey) return;
  const list: unknown = JSON.parse(raw ?? '[]');
  if (!Array.isArray(list)) throw new Error('Invalid model bindings.');
  const matches = (list as Binding[]).filter(item => item && typeof item.token === 'string' &&
    (!auth || matchesBearer(auth, item.token)) && (!apiKey || matchesBearer(`Bearer ${apiKey}`, item.token)));
  if (matches.length !== 1) return;
  const item = matches[0];
  if (typeof item.teamId !== 'string' || typeof item.memberId !== 'string' ||
    (item.harness !== undefined && !modelHarnesses.includes(item.harness))) throw new Error('Invalid model binding.');
  return item;
}

export function eligibility(race: Race, identity: Binding, at: number): { motion: Motion; denied?: string } {
  if (at < race.startsAt || at >= race.endsAt || !inPlay(race, at)) return { motion: 'Unknown', denied: 'The race is not active.' };
  const leg = activeLeg(race, identity.teamId, at);
  if (leg?.memberId !== identity.memberId ||
    !race.members.some(member => member.teamId === identity.teamId && member.id === identity.memberId)) {
    return { motion: 'Unknown', denied: 'The key must belong to the current active runner.' };
  }
  const motion = motionAt(race, leg, at).status;
  return motion === 'Moving' ? { motion } : { motion, denied: `Fresh eligible motion is required (current state: ${motion}).` };
}

export async function readBody(request: Request, max: number) {
  if (Number(request.headers.get('content-length')) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > max) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}
