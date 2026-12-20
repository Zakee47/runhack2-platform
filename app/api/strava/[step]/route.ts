import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { browserOrigin } from '../../../../lib/origin';

const stateCookie = 'runhack-strava-state';
export async function GET(request: NextRequest, context: { params: Promise<{ step: string }> }) {
  const { step } = await context.params;
  const back = new URL('/runner', browserOrigin(request.headers, new URL(request.url)));
  if (step === 'connect') {
    const clientId = process.env.STRAVA_CLIENT_ID;
    const redirect = process.env.STRAVA_REDIRECT_URI;
    if (!clientId || !redirect) {
      back.searchParams.set('strava', 'unconfigured');
      return NextResponse.redirect(back);
    }
    const state = randomUUID();
    const target = new URL('https://www.strava.com/oauth/authorize');
    target.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'activity:read', state }).toString();
    const response = NextResponse.redirect(target);
    response.cookies.set(stateCookie, state, { httpOnly: true, secure: back.protocol === 'https:', sameSite: 'lax', maxAge: 600, path: '/' });
    return response;
  }
  if (step !== 'callback') return new NextResponse(null, { status: 404 });
  const state = request.cookies.get(stateCookie)?.value;
  back.searchParams.set('strava', state && request.nextUrl.searchParams.get('state') === state && request.nextUrl.searchParams.has('code') ? 'scaffold' : 'cancelled');
  const response = NextResponse.redirect(back);
  response.cookies.delete(stateCookie);
  return response;
}
