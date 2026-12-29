import { RateLimiterPostgres } from "rate-limiter-flexible";
import { pool } from "./db";

// Counted in Postgres, because serverless instances share no memory.
const limiter = (keyPrefix: string, points: number, duration: number) =>
  new RateLimiterPostgres({ storeClient: pool, storeType: "pool", tableName: "rate_limits", tableCreated: true, keyPrefix, points, duration });

/** Failed and pending sign-ins per address. A successful one clears the count. */
export const signInLimit = limiter("sign-in", 10, 15 * 60);
/** New customer requests per reviewer. Each one can start an agent run. */
export const newRequestLimit = limiter("new-request", 20, 60);

/** Uses one attempt. Returns a 429 response when none are left, otherwise null. */
export async function overLimit(limit: RateLimiterPostgres, key: string) {
  try {
    await limit.consume(key);
    return null;
  } catch (refusal) {
    if (refusal instanceof Error) throw refusal; // the store failed, which is not a refusal
    const seconds = Math.ceil((refusal as { msBeforeNext: number }).msBeforeNext / 1000);
    const wait = seconds < 60 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`;
    return Response.json({ message: `Too many attempts. Try again in ${wait}.` }, { status: 429, headers: { "retry-after": String(seconds) } });
  }
}
