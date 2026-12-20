import { RaceError } from './race.ts';
import type { Race } from './race.ts';

interface SessionBinding { orgId: string; sessionId: string; teamId: string }

export function devinSessionBindings(raw: string | undefined, race: Race): SessionBinding[] {
  let bindings: SessionBinding[];
  try { bindings = JSON.parse(raw ?? '[]'); }
  catch { throw new RaceError('Invalid Devin session bindings.'); }
  if (!Array.isArray(bindings)) throw new RaceError('Invalid Devin session bindings.');
  const sessions = new Set<string>();
  for (const binding of bindings) {
    if (!binding || typeof binding.orgId !== 'string' || !/^org-[\w-]+$/.test(binding.orgId) ||
      typeof binding.sessionId !== 'string' || !/^devin-[\w-]+$/.test(binding.sessionId) ||
      !race.teams.some(team => team.id === binding.teamId) || sessions.has(binding.sessionId)) {
      throw new RaceError('Invalid or duplicate Devin session binding.');
    }
    sessions.add(binding.sessionId);
  }
  return bindings;
}

export function devinSessionUrl(binding: SessionBinding) {
  return `https://api.devin.ai/v3/organizations/${encodeURIComponent(binding.orgId)}/sessions/${encodeURIComponent(binding.sessionId)}`;
}
