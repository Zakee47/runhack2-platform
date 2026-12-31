import { NextRequest, NextResponse } from 'next/server';
import { matchesBearer } from '../../../../lib/bearer';
import { pollDevin, pollDevinTeams } from '../../../../lib/connectors';
import { ingest } from '../../../../lib/race';
import { failure, raceMode, record, sharedRace } from '../../../../lib/store';

export async function POST(request: NextRequest) {
  if (!matchesBearer(request.headers.get('authorization'), process.env.RUNHACK_POLL_TOKEN)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    const race = sharedRace();
    let accepted = 0;
    const details = raceMode()
      ? await pollDevinTeams(race, activity => { if (record(race, activity, Date.now())) accepted++; })
      : await pollDevin(race, activity => { if (ingest(race, activity, Date.now())) accepted++; });
    return NextResponse.json({ accepted, ...details });
  } catch (error) { return failure(error); }
}
