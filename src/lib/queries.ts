import { and, asc, desc, eq, ne } from "drizzle-orm";
import { loadFacts } from "./actions";
import { db } from "./db";
import { findViolation } from "./policy";
import { describeStep } from "./steps";
import { agentRuns, customers, decisions, orders, requests, toolCalls } from "./schema";

export async function listRequests() {
  // shortcut: newest 200 only, add cursor pagination when the queue outgrows it.
  return db.select({
    id: requests.id, message: requests.message, status: requests.status, createdAt: requests.createdAt,
    customer: customers.name,
    decision: {
      id: decisions.id, status: decisions.status, action: decisions.action, orderId: decisions.orderId,
      amountCents: decisions.amountCents, policyReasons: decisions.policyReasons, decidedBy: decisions.decidedBy,
    },
  }).from(requests)
    .innerJoin(customers, eq(customers.id, requests.customerId))
    .leftJoin(decisions, eq(decisions.requestId, requests.id))
    .orderBy(desc(requests.createdAt), desc(requests.id)).limit(200);
}

export async function getRequest(id: number) {
  const [row] = await db.select({ request: requests, customer: customers, decision: decisions }).from(requests)
    .innerJoin(customers, eq(customers.id, requests.customerId))
    .leftJoin(decisions, eq(decisions.requestId, requests.id))
    .where(eq(requests.id, id));
  if (!row) return null;
  const { decision } = row;

  // Model names, raw reasoning and provider errors stay in the database. The browser gets the steps of the attempt that counted.
  const [run] = await db.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.requestId, id)).orderBy(desc(agentRuns.id)).limit(1);
  const steps = run
    ? await db.select({ id: toolCalls.id, tool: toolCalls.tool, input: toolCalls.input, output: toolCalls.output })
        .from(toolCalls).where(eq(toolCalls.runId, run.id)).orderBy(asc(toolCalls.id)) : [];
  const facts = decision?.orderId ? await loadFacts(db, decision.orderId) : null;
  const related = decision?.orderId
    ? await db.select({ requestId: decisions.requestId, status: decisions.status, action: decisions.action, message: requests.message })
        .from(decisions).innerJoin(requests, eq(requests.id, decisions.requestId))
        .where(and(eq(decisions.orderId, decision.orderId), ne(decisions.id, decision.id))).orderBy(desc(decisions.id)) : [];

  // Same rule that runs at approval, so the reviewer learns about a refusal before clicking.
  const wouldBlock = decision?.status === "pending" && decision.action !== "none" && facts
    ? findViolation(facts, decision.action, decision.amountCents) : null;
  return { ...row, steps: steps.map((s) => ({ id: s.id, ...describeStep(s, !decision) })), facts, related, wouldBlock };
}

export async function listCustomers() {
  const people = await db.select().from(customers).orderBy(asc(customers.id));
  const owned = await db.select({ id: orders.id, customerId: orders.customerId }).from(orders).orderBy(asc(orders.id));
  return people.map((p) => ({ id: p.id, name: p.name, orders: owned.filter((o) => o.customerId === p.id).map((o) => o.id) }));
}

/** Shape of T after a trip through JSON. */
export type Wire<T> = T extends Date ? string : T extends (infer U)[] ? Wire<U>[] : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
export type QueueRow = Wire<Awaited<ReturnType<typeof listRequests>>[number]>;
export type RequestDetail = Wire<NonNullable<Awaited<ReturnType<typeof getRequest>>>>;
export type CustomerOption = Awaited<ReturnType<typeof listCustomers>>[number];
