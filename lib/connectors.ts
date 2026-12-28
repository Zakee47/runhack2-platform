import { matchesBearer } from './bearer';
import { RaceError } from './race';
import type { Activity, Harness, Race } from './race';
import { number, string } from './store';

interface HookBinding { harness: Harness; token: string; teamId: string; memberId: string }
interface DevinBinding { orgId: string; sessionId: string; accounts: Record<string, { teamId: string; memberId: string }> }

export function hookBinding(source: Harness, header: string | null) {
  const bindings: HookBinding[] = JSON.parse(process.env.RUNHACK_HOOK_BINDINGS ?? '[]');
  return bindings.find(bind => bind.harness === source && matchesBearer(header, bind.token));
}

export function normalize(source: Harness, binding: HookBinding, input: Record<string, unknown>, now: number): Activity {
  const nativePrompt = source === 'claude-code' && input.hook_event_name === 'UserPromptSubmit';
  const kind = nativePrompt ? 'human' : input.kind;
  if (kind !== 'human' && kind !== 'autonomous' && kind !== 'usage') throw new RaceError('Unsupported activity kind.');
  return {
    id: string(input.id, 'stable event ID', 180), at: number(input.at, 'event time', 0, now + 2000),
    harness: source, teamId: binding.teamId, memberId: binding.memberId, kind,
    ...(input.inputTokens === undefined ? {} : { inputTokens: number(input.inputTokens, 'input tokens', 0, 100_000_000) }),
    ...(input.outputTokens === undefined ? {} : { outputTokens: number(input.outputTokens, 'output tokens', 0, 100_000_000) }),
  };
}

interface DevinMessage { event_id?: string; source?: string; origin?: string; user_id?: string; created_at?: number }
interface DevinPage { items: DevinMessage[]; end_cursor?: string; has_next_page?: boolean }

export async function pollDevin(race: Race, onEvent: (activity: Activity) => void) {
  const apiKey = process.env.RUNHACK_DEVIN_API_KEY;
  const bindings: DevinBinding[] = JSON.parse(process.env.RUNHACK_DEVIN_BINDINGS ?? '[]');
  if (!apiKey || !bindings.length) throw new RaceError('Devin poller is not configured.');
  let unmatched = 0;
  let truncated = 0;
  for (const binding of bindings) {
    const url = new URL(`https://api.devin.ai/v3/organizations/${encodeURIComponent(binding.orgId)}/sessions/${encodeURIComponent(binding.sessionId)}/messages`);
    url.searchParams.set('first', '100');
    const deadline = AbortSignal.timeout(8000);
    for (let page = 0; page < 5; page++) {
      let response: Response;
      try { response = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: deadline, cache: 'no-store' }); }
      catch { throw new RaceError('Devin message endpoint could not be reached.'); }
      if (!response.ok) throw new RaceError(`Devin message endpoint returned HTTP ${response.status}.`);
      const result = await response.json() as DevinPage;
      for (const message of result.items) {
        if (!message.created_at || !message.event_id) continue;
        const at = message.created_at < 1e12 ? message.created_at * 1000 : message.created_at;
        if (at < race.startsAt || at >= race.endsAt) continue;
        const identity = message.user_id && Object.hasOwn(binding.accounts, message.user_id) ? binding.accounts[message.user_id] : undefined;
        if (message.source !== 'user') continue;
        if (!identity) { unmatched++; continue; }
        onEvent({ ...identity, id: `${binding.sessionId}/${message.event_id}`, at, harness: 'devin', kind: 'human' });
      }
      if (!result.has_next_page || !result.end_cursor) break;
      if (page === 4) truncated++;
      url.searchParams.set('after', result.end_cursor);
    }
  }
  return { unmatched, truncated };
}

interface DevinSession { session_id?: string }

// Race day: finds every session in each linked team's Devin organization that changed since the start gun, then
// reads who sent each human message and when. Message text is never requested into storage: only the sender,
// the time and the event ID are kept. A message from a Devin user bound to no runner is counted, not attributed.
export async function pollDevinTeams(race: Race, onEvent: (activity: Activity) => void, request: typeof fetch = fetch) {
  const keys = JSON.parse(process.env.RUNHACK_DEVIN_KEYS ?? '{}') as Record<string, string>;
  let unmatched = 0, sessions = 0;
  const failed: string[] = [];
  for (const [teamId, orgId] of Object.entries(race.devinOrgs)) {
    const apiKey = keys[teamId] ?? process.env.RUNHACK_DEVIN_API_KEY;
    const senders = new Map(race.members.flatMap(member => member.teamId === teamId && member.devinUser ? [[member.devinUser, member.id] as const] : []));
    if (!apiKey || !senders.size) { failed.push(teamId); continue; }
    const headers = { Authorization: `Bearer ${apiKey}` };
    const base = `https://api.devin.ai/v3/organizations/${encodeURIComponent(orgId)}/sessions`;
    try {
      const list = await request(`${base}?first=200&updated_after=${Math.floor(race.startsAt / 1000)}`, { headers, cache: 'no-store' });
      if (!list.ok) throw new RaceError(`HTTP ${list.status}`);
      for (const session of ((await list.json()) as { items?: DevinSession[] }).items ?? []) {
        if (!session.session_id) continue;
        sessions++;
        const url = new URL(`${base}/${encodeURIComponent(session.session_id)}/messages`);
        url.searchParams.set('first', '200');
        for (let page = 0; page < 5; page++) {
          const response = await request(url, { headers, cache: 'no-store' });
          if (!response.ok) throw new RaceError(`HTTP ${response.status}`);
          const result = await response.json() as DevinPage;
          for (const message of result.items) {
            if (!message.created_at || !message.event_id || message.source !== 'user') continue;
            const at = message.created_at < 1e12 ? message.created_at * 1000 : message.created_at;
            if (at < race.startsAt || at >= race.endsAt) continue;
            const memberId = message.user_id ? senders.get(message.user_id) : undefined;
            if (!memberId) { unmatched++; continue; }
            onEvent({ teamId, memberId, id: `${session.session_id}/${message.event_id}`, at, harness: 'devin', kind: 'human' });
          }
          if (!result.has_next_page || !result.end_cursor) break;
          url.searchParams.set('after', result.end_cursor);
        }
      }
    } catch { failed.push(teamId); }
  }
  return { sessions, unmatched, failed };
}
