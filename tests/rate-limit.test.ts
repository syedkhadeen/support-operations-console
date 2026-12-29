import "./env";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { pool } from "../src/lib/db";
import { overLimit, signInLimit } from "../src/lib/rate-limit";

after(() => pool.end());

test("30 simultaneous sign-in attempts: 10 pass, 20 get a 429, other addresses are unaffected", async () => {
  const address = randomUUID();
  const results = await Promise.all(Array.from({ length: 30 }, () => overLimit(signInLimit, address)));
  assert.equal(results.filter((r) => r === null).length, 10);
  const refused = results.find((r) => r !== null)!;
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  assert.equal(await overLimit(signInLimit, randomUUID()), null);
});
