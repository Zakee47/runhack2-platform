import { NextRequest, NextResponse } from 'next/server';
import { hookBinding, normalize } from '../../../../lib/connectors';
import { harnesses } from '../../../../lib/race';
import { connectionByToken } from '../../../../lib/raceday';
import { body, failure, record, sharedRace } from '../../../../lib/store';

// The one event contract every harness posts to: `{ id, at, kind }` with a bearer token that names the runner.
export async function POST(request: NextRequest, context: { params: Promise<{ harness: string }> }) {
  const { harness } = await context.params;
  const source = harnesses.find(item => item === harness);
  if (!source) return NextResponse.json({ error: 'Unknown integration.' }, { status: 404 });
  try {
    const race = sharedRace();
    const header = request.headers.get('authorization');
    const connection = connectionByToken(race, header?.startsWith('Bearer ') ? header.slice(7) : null);
    const binding = connection?.harness === source ? { harness: source, token: '', teamId: connection.teamId, memberId: connection.memberId } : hookBinding(source, header);
    if (!binding) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
    const input = await body(request);
    const now = Date.now();
    const accepted = record(race, normalize(source, binding, input, now), now);
    return NextResponse.json({ accepted, duplicate: !accepted });
  } catch (error) { return failure(error); }
}
