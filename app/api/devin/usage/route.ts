import { NextResponse } from 'next/server';
import { matchesBearer } from '../../../../lib/bearer';
import { importDevinConsumption } from '../../../../lib/devin-consumption';
import { failure, sharedRace } from '../../../../lib/store';

export async function POST(request: Request) {
  if (!matchesBearer(request.headers.get('authorization'), process.env.RUNHACK_POLL_TOKEN)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  try { return NextResponse.json(await importDevinConsumption(sharedRace(), process.env)); }
  catch (error) { return failure(error); }
}
