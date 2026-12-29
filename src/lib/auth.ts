import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { getIronSession } from "iron-session";
import { cookies } from "next/headers";
import { db } from "./db";
import { reviewers } from "./schema";

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>;

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await derive(password, salt, 64)).toString("hex")}`;
}
async function matches(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(hash, "hex"));
}
// Compared against when the username is unknown, so both cases take the same time.
const NOBODY = `${"0".repeat(32)}:${"0".repeat(128)}`;

export async function checkLogin(username: string, password: string) {
  const [found] = await db.select().from(reviewers).where(eq(reviewers.username, username.toLowerCase()));
  const ok = await matches(password, found?.passwordHash ?? NOBODY);
  return ok && found ? found.name : null;
}

export async function getSession() {
  return getIronSession<{ reviewer?: string }>(await cookies(), {
    password: process.env.SESSION_SECRET ?? "",
    cookieName: "support-desk",
    ttl: 12 * 60 * 60,
  });
}

/** Checked against the table on every call, so removing a reviewer ends their session at once. */
export async function currentReviewer() {
  const { reviewer } = await getSession();
  if (!reviewer) return null;
  const [found] = await db.select({ name: reviewers.name }).from(reviewers).where(eq(reviewers.name, reviewer));
  return found?.name ?? null;
}
export const signInFirst = () => Response.json({ message: "Sign in to continue." }, { status: 401 });
