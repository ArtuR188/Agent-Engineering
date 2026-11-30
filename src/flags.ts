export type FlagReader = (key: string) => Promise<unknown>;

/**
 * Читає ключ із Vercel Edge Config на кожен запит (без редеплою).
 * Формат EDGE_CONFIG: https://edge-config.vercel.com/ecfg_...?token=...
 * 404 означає «сховище досяжне, ключа немає» (повертає undefined);
 * відсутній EDGE_CONFIG, 401/403/5xx або мережевий збій кидають помилку.
 */
export async function readEdgeConfigFlag(
  key: string,
  connectionString: string | undefined = process.env.EDGE_CONFIG?.trim() || process.env.GLOBAL_CONFIG?.trim(),
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  if (!connectionString || connectionString.trim() === '') {
    throw new Error('EDGE_CONFIG connection string is not configured');
  }
  const parsed = new URL(connectionString.trim());
  const token = parsed.searchParams.get('token');
  if (!token) {
    throw new Error('EDGE_CONFIG missing token query parameter');
  }
  const basePath = parsed.pathname.replace(/\/+$/, '');
  const itemUrl = `${parsed.origin}${basePath}/item/${encodeURIComponent(key)}?token=${encodeURIComponent(token)}`;

  const res = await fetchImpl(itemUrl, {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(3000),
  });
  if (res.status === 404) return undefined;
  if (!res.ok) {
    throw new Error(`Edge Config HTTP ${res.status}`);
  }
  return (await res.json()) as unknown;
}

/** Тільки явне true вмикає агента; недосяжне сховище = вимкнено (fail-closed). */
export async function isAgentEnabled(
  reader: FlagReader = readEdgeConfigFlag,
): Promise<boolean> {
  try {
    return (await reader('agentEnabled')) === true;
  } catch {
    return false;
  }
}

/** Окрема перевірка досяжності сховища для /api/ready (не плутає «вимкнено» зі збоєм). */
export async function probeFlagStore(
  reader: FlagReader = readEdgeConfigFlag,
): Promise<boolean> {
  try {
    await reader('agentEnabled');
    return true;
  } catch {
    return false;
  }
}

/** Необовʼязковий динамічний поріг запитів із Edge Config для швидкої перевірки стелі без редеплою. */
export async function readDynamicMaxRequests(
  reader: FlagReader = readEdgeConfigFlag,
): Promise<number | null> {
  try {
    const val = await reader('dailyMaxRequests');
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Math.floor(val);
    }
    return null;
  } catch {
    return null;
  }
}
