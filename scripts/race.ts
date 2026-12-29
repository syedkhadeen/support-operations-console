// Fires simultaneous calls at a running deployment.
// Signs in with REVIEWER_LOGINS from .env.local, one session per reviewer.
//   pnpm race http://localhost:3000            three reviewers click approve four times each, at once
//   pnpm race http://localhost:3000 6 1054     two refund requests for order 1054 from customer 6 (uses the live agent)
import type { QueueRow } from "../src/lib/queries";

const [base = "http://localhost:3000", customerId, orderId] = process.argv.slice(2);
const post = (path: string, body: object, cookie = "") =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
const cookies = await Promise.all((process.env.REVIEWER_LOGINS ?? "").split(",").map(async (pair) => {
  const [username, password] = pair.trim().split("=");
  const res = await post("/api/session", { username, password });
  if (!res.ok) throw new Error(`Sign-in failed for "${username}". Check REVIEWER_LOGINS in .env.local.`);
  return res.headers.getSetCookie()[0].split(";")[0];
}));
const queue = async () => (await (await fetch(`${base}/api/requests`, { headers: { cookie: cookies[0] } })).json()) as QueueRow[];

if (customerId && orderId) {
  const message = `My order ${orderId} never arrived. Please refund the full amount.`;
  const ids = await Promise.all([1, 2].map(async () => (await (await post("/api/requests", { customerId: Number(customerId), message }, cookies[0])).json()).id));
  let mine: QueueRow[] = [];
  for (let i = 0; i < 55 && (mine.length < 2 || mine.some((r) => r.status === "processing")); i++) {
    await new Promise((done) => setTimeout(done, 1000));
    mine = (await queue()).filter((r) => ids.includes(r.id));
  }
  for (const r of mine) console.log(`request ${r.id}: ${r.decision?.status ?? "still processing"}. ${r.decision?.policyReasons.join(" ") ?? ""}`);
} else {
  const target = (await queue()).find((r) => r.decision?.status === "pending" && r.decision.action !== "none");
  if (!target) throw new Error("No pending escalation with an action. Reseed, or send a new request.");
  const responses = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    post(`/api/decisions/${target.decision!.id}/review`, { verdict: "approve" }, cookies[i % cookies.length])));
  for (const res of responses) console.log(res.status, (await res.json()).message);
}
