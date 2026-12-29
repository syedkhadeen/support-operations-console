import { migrate } from "drizzle-orm/node-postgres/migrator";
import { notInArray, sql } from "drizzle-orm";
import { db, pool } from "../src/lib/db";
import { seed } from "../src/lib/seed";
import { hashPassword } from "../src/lib/auth";
import { customers, reviewers } from "../src/lib/schema";

const NAMES: Record<string, string> = { khadeen: "Syed Khadeen", ayesha: "Ayesha Khan", bilal: "Bilal Ahmed" };

await migrate(db, { migrationsFolder: "migrations" });
// Runs every time, so changing REVIEWER_LOGINS and rerunning rotates the passwords.
for (const [username, name] of Object.entries(NAMES)) {
  const password = new Map((process.env.REVIEWER_LOGINS ?? "").split(",").map((pair) => pair.trim().split("=") as [string, string])).get(username);
  if (!password) throw new Error(`REVIEWER_LOGINS has no password for "${username}". See .env.example.`);
  const passwordHash = await hashPassword(password);
  await db.insert(reviewers).values({ username, name, passwordHash }).onConflictDoUpdate({ target: reviewers.username, set: { passwordHash } });
}
await db.delete(reviewers).where(notInArray(reviewers.username, Object.keys(NAMES)));

if (process.argv.includes("--reset"))
  await db.execute(sql`TRUNCATE customers, orders, requests, agent_runs, tool_calls, decisions, refunds, replacements RESTART IDENTITY CASCADE`);

if (await db.$count(customers)) console.log("Migrated. Data already present, seed skipped (use --reset to wipe and reseed).");
else {
  await seed();
  console.log("Migrated and seeded.");
}
await pool.end();
