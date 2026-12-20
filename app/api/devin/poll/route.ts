import { NextRequest, NextResponse } from 'next/server';
import { matchesBearer } from '../../../../lib/bearer';
import { pollDevin } from '../../../../lib/connectors';
import { ingest } from '../../../../lib/race';
import { failure, sharedRace } from '../../../../lib/store';

export async function POST(request: NextRequest) {
  if (!matchesBearer(request.headers.get('authorization'), process.env.RUNHACK_POLL_TOKEN)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    const race = sharedRace();
    let accepted = 0;
    const details = await pollDevin(race, activity => { if (ingest(race, activity, Date.now())) accepted++; });
    return NextResponse.json({ accepted, ...details });
  } catch (error) { return failure(error); }
}
