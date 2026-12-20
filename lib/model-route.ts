import { proxyModel } from './model-proxy';
import type { ModelEndpoint } from './model-proxy';
import { sharedRace } from './store';

export function modelRoute(request: Request, endpoint: ModelEndpoint) {
  return proxyModel(request, endpoint, {
    race: () => process.env.RUNHACK_SHARED_DEMO === '1' ? sharedRace() : undefined,
    env: process.env,
    now: Date.now,
    fetch,
    log: record => console.info(JSON.stringify({ event: 'runhack_model_request', ...record })),
  });
}
