import { RaceError } from './race.ts';
import type { DevinConsumption, Race } from './race.ts';

interface SessionBinding { orgId: string; sessionId: string; teamId: string }

export async function importDevinConsumption(race: Race, env: Record<string, string | undefined>, request: typeof fetch = fetch) {
  const apiKey = env.RUNHACK_DEVIN_API_KEY ?? env.DEVIN_API_KEY;
  let bindings: SessionBinding[];
  try { bindings = JSON.parse(env.RUNHACK_DEVIN_ACU_BINDINGS ?? '[]'); }
  catch { throw new RaceError('Invalid Devin consumption bindings.'); }
  if (!apiKey || !Array.isArray(bindings) || !bindings.length) throw new RaceError('Devin consumption import is not configured.');
  const sessions = new Set<string>();
  for (const binding of bindings) {
    if (!binding || typeof binding.orgId !== 'string' || !binding.orgId.startsWith('org-') ||
      typeof binding.sessionId !== 'string' || !binding.sessionId.startsWith('devin-') ||
      !race.teams.some(team => team.id === binding.teamId) || sessions.has(binding.sessionId)) {
      throw new RaceError('Invalid or duplicate Devin consumption binding.');
    }
    sessions.add(binding.sessionId);
  }
  const deadline = AbortSignal.timeout(8000);
  const results: DevinConsumption[] = [];
  for (const binding of bindings) {
    const url = `https://api.devin.ai/v3/organizations/${encodeURIComponent(binding.orgId)}/consumption/daily/sessions/${encodeURIComponent(binding.sessionId)}`;
    let response: Response;
    try {
      response = await request(url, {
        headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: deadline, cache: 'no-store',
      });
    } catch { throw new RaceError('Devin consumption endpoint could not be reached.'); }
    if (!response.ok) throw new RaceError(`Devin consumption endpoint returned HTTP ${response.status}.`);
    const body = await response.json();
    const acus = body?.total_acus;
    if (typeof acus !== 'number' || !Number.isFinite(acus) || acus < 0) throw new RaceError('Devin returned invalid consumption totals.');
    results.push({ teamId: binding.teamId, acus });
  }
  race.devinConsumption = results;
  return { imported: results.length };
}
