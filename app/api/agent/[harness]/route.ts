import { NextRequest, NextResponse } from 'next/server';
import { hookBinding, normalize } from '../../../../lib/connectors';
import { harnesses, ingest } from '../../../../lib/race';
import { body, failure, sharedRace } from '../../../../lib/store';

export async function POST(request: NextRequest, context: { params: Promise<{ harness: string }> }) {
  const { harness } = await context.params;
  const source = harnesses.find(item => item === harness);
  if (!source) return NextResponse.json({ error: 'Unknown integration.' }, { status: 404 });
  try {
    const binding = hookBinding(source, request.headers.get('authorization'));
    if (!binding) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
    const input = await body(request);
    const now = Date.now();
    const accepted = ingest(sharedRace(), normalize(source, binding, input, now), now);
    return NextResponse.json({ accepted, duplicate: !accepted });
  } catch (error) { return failure(error); }
}
