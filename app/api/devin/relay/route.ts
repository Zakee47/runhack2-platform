import { relayDevinPrompt } from '../../../../lib/devin-relay';
import { sharedRace } from '../../../../lib/store';

export function POST(request: Request) {
  return relayDevinPrompt(request, {
    race: () => process.env.RUNHACK_SHARED_DEMO === '1' ? sharedRace() : undefined,
    env: process.env,
    now: Date.now,
    fetch,
    log: record => console.info(JSON.stringify({ event: 'runhack_devin_relay', ...record })),
  });
}
