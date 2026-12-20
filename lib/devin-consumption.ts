import { devinSessionBindings, devinSessionUrl } from './devin-sessions.ts';
import { RaceError } from './race.ts';
import type { DevinConsumption, Race } from './race.ts';

export async function importDevinConsumption(race: Race, env: Record<string, string | undefined>, request: typeof fetch = fetch) {
  const apiKey = env.RUNHACK_DEVIN_API_KEY ?? env.DEVIN_API_KEY;
  const bindings = devinSessionBindings(env.RUNHACK_DEVIN_ACU_BINDINGS ?? env.RUNHACK_DEVIN_RELAY_BINDINGS, race);
  if (!apiKey || !bindings.length) throw new RaceError('Devin consumption import is not configured.');
  const deadline = AbortSignal.timeout(8000);
  const readings: { orgId: string; sessionId: string; teamId: string; total: number }[] = [];
  for (const binding of bindings) {
    let response: Response;
    try {
      response = await request(devinSessionUrl(binding), {
        headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: deadline, cache: 'no-store',
      });
    } catch { throw new RaceError('Devin session endpoint could not be reached.'); }
    if (!response.ok) throw new RaceError(`Devin session endpoint returned HTTP ${response.status}.`);
    const body = await response.json().catch(() => null);
    const total = body?.acus_consumed;
    if (typeof total !== 'number' || !Number.isFinite(total) || total < 0) throw new RaceError('Devin returned invalid consumption totals.');
    readings.push({ ...binding, total });
  }
  const results = [...race.devinConsumption];
  for (const { total, ...binding } of readings) {
    const index = results.findIndex(entry => entry.orgId === binding.orgId && entry.sessionId === binding.sessionId);
    const previous: DevinConsumption | undefined = results[index];
    if (!previous) {
      results.push({ ...binding, lastTotal: total, acus: 0 });
    } else {
      if (previous.teamId !== binding.teamId) throw new RaceError('A Devin session cannot change teams during a race.');
      const lastTotal = Math.max(previous.lastTotal, total);
      results[index] = { ...previous, lastTotal, acus: previous.acus + (lastTotal - previous.lastTotal) };
    }
  }
  race.devinConsumption = results;
  return { imported: readings.length };
}
