import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { matchesBearer } from '../../../lib/bearer';
import { browserOrigin } from '../../../lib/origin';
import { RaceError } from '../../../lib/race';
import { hashSecret } from '../../../lib/raceday';
import { body, commit, failure, organizerCookie, organizerProof, raceMode, runnerCookie, secureCookie, string } from '../../../lib/store';

// Signs a browser in: an organizer or marshal with the organizer token, a runner's phone with a check-in desk code.
export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== browserOrigin(request.headers, new URL(request.url))) return NextResponse.json({ error: 'Use the Run Hack dashboard to send this request.' }, { status: 403 });
  try {
    if (!raceMode()) throw new RaceError('Sign-in is only used on race day.');
    const input = await body(request);
    const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    if (input.token !== undefined) {
      if (!matchesBearer(`Bearer ${string(input.token, 'organizer token', 200)}`, process.env.RUNHACK_ORGANIZER_TOKEN)) return NextResponse.json({ error: 'That organizer token is not right.' }, { status: 401 });
      response.cookies.set(organizerCookie, organizerProof(), secureCookie(request));
      return response;
    }
    const token = randomBytes(32).toString('base64url');
    const connection = commit({ at: Date.now(), type: 'pairing.redeem', codeHash: hashSecret(string(input.code, 'pairing code', 40).toUpperCase()), tokenHash: hashSecret(token), id: randomUUID() }) as { path: string };
    if (connection.path !== 'phone') throw new RaceError('That code pairs a coding tool. Run the command shown at the check-in desk instead.');
    response.cookies.set(runnerCookie, token, secureCookie(request));
    return response;
  } catch (error) { return failure(error); }
}

export function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.delete(organizerCookie);
  response.cookies.delete(runnerCookie);
  return response;
}
