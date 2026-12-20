import { NextRequest, NextResponse } from 'next/server';
import { matchesBearer } from '../../../lib/connectors';
import { recordChipRead } from '../../../lib/laps';
import { body, failure, number, sharedRace, string } from '../../../lib/store';

export async function POST(request: NextRequest) {
  if (!matchesBearer(request.headers.get('authorization'), process.env.RUNHACK_RFID_TOKEN)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }
  try {
    const now = Date.now();
    const input = await body(request);
    const readerId = string(process.env.RUNHACK_RFID_READER_ID, 'configured finish reader ID');
    const bindings = JSON.parse(process.env.RUNHACK_RFID_TAGS ?? '{}') as Record<string, string>;
    const status = recordChipRead(sharedRace(), {
      readerId: string(input.readerId, 'reader ID'), tagId: string(input.tagId, 'tag ID'),
      at: number(input.timestamp, 'timestamp (Unix milliseconds)', 0, now),
    }, { readerId, tags: new Map(Object.entries(bindings)) }, now);
    return NextResponse.json({ status });
  } catch (error) { return failure(error); }
}
