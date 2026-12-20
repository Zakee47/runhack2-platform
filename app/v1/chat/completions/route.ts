import { modelRoute } from '../../../../lib/model-route';

export function POST(request: Request) {
  return modelRoute(request, 'chat/completions');
}
