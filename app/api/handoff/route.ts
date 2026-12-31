import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { matchesBearer } from '../../../lib/bearer';
import { RaceError } from '../../../lib/race';
import { body, commit, failure, journal, raceMode, string } from '../../../lib/store';

// Handoff-zone hardware posts the same event the phone and the marshal's tablet produce:
// `{ method: "kiosk" | "rfid-mat", action: "in" | "out", memberId }` or `{ ..., tagId }` for a chip mat.
export async function POST(request: NextRequest) {
  if (!matchesBearer(request.headers.get('authorization'), process.env.RUNHACK_HANDOFF_TOKEN)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    if (!raceMode()) throw new RaceError('Handoff hardware is only used on race day.');
    const input = await body(request);
    if ((input.method !== 'kiosk' && input.method !== 'rfid-mat') || (input.action !== 'in' && input.action !== 'out')) throw new RaceError('Invalid handoff event.');
    const tags = JSON.parse(process.env.RUNHACK_RFID_TAGS ?? '{}') as Record<string, string>;
    const memberId = input.tagId === undefined ? string(input.memberId, 'runner') : tags[string(input.tagId, 'tag ID')];
    const member = journal().race.members.find(item => item.id === memberId);
    if (!member) throw new RaceError('Unknown runner.');
    commit({ at: Date.now(), type: 'handoff', event: { id: randomUUID(), teamId: member.teamId, memberId: member.id, action: input.action, method: input.method } });
    return NextResponse.json({ ok: true, teamId: member.teamId, memberId: member.id });
  } catch (error) { return failure(error); }
}
