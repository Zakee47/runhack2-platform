import { NextRequest, NextResponse } from 'next/server';
import { RaceError } from '../../../../lib/race';
import { body, failure } from '../../../../lib/store';

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const token = process.env.STRAVA_WEBHOOK_VERIFY_TOKEN;
  const challenge = params.get('hub.challenge');
  if (!token || !challenge || params.get('hub.mode') !== 'subscribe' || params.get('hub.verify_token') !== token) {
    return NextResponse.json({ error: 'Subscription verification failed.' }, { status: 403 });
  }
  return NextResponse.json({ 'hub.challenge': challenge });
}

function isId(value: unknown) {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ||
    (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value));
}

export async function POST(request: NextRequest) {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > 16_384) {
    return NextResponse.json({ error: 'Request too large.' }, { status: 413 });
  }
  try {
    const event = await body(request);
    if (!(
      (event.object_type === 'activity' && (event.aspect_type === 'create' || event.aspect_type === 'update' || event.aspect_type === 'delete')) ||
      (event.object_type === 'athlete' && event.aspect_type === 'update')
    ) || !isId(event.object_id) || !isId(event.owner_id) || (event.upload_id != null && !isId(event.upload_id))) {
      throw new RaceError('Invalid Strava webhook event.');
    }
    return NextResponse.json({ ok: true, queued: false });
  } catch (error) { return failure(error); }
}
