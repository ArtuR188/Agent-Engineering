import { checkDailyBudget } from '../../../src/budget';
import { probeFlagStore } from '../../../src/flags';
import { json } from '../../../src/http';

export async function GET(): Promise<Response> {
  const [flagStore, budget] = await Promise.all([
    probeFlagStore(),
    checkDailyBudget(),
  ]);

  const checks = {
    key: Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()),
    flagStore,
    budget: budget.ok,
  };
  const ok = Object.values(checks).every(Boolean);
  return json(
    {
      ok,
      checks,
      ...(budget.reason !== undefined ? { budgetReason: budget.reason } : {}),
    },
    ok ? 200 : 503,
  );
}
