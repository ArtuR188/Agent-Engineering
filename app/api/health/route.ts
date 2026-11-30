import type { HealthResponse } from '../../../src/health';
import { json } from '../../../src/http';

/** НЕ викликає модель: моніторинг не витрачає квоту. */
export function GET(): Response {
  const body: HealthResponse = {
    ok: true,
    status: 'ok',
    commit:
      process.env.VERCEL_GIT_COMMIT_SHA ??
      process.env.APP_COMMIT_SHA ??
      'unknown',
    timestamp: new Date().toISOString(),
  };

  return json(body, 200);
}
