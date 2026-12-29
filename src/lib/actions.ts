import { and, eq, lt, sql } from "drizzle-orm";
import { db, type Tx } from "./db";
import { unclearIntent } from "./intent";
import { findViolation, reasonsForHuman, type Action, type OrderFacts, type Violation } from "./policy";
import { agentRuns, decisions, orders, refunds, replacements, requests } from "./schema";

class GuardrailError extends Error {
  constructor(readonly violation: Violation) {
    super(violation.message);
  }
}

/** Maps a constraint failure to the rule it enforces. Anything unknown stays an error. */
function asViolation(error: unknown): Violation | null {
  if (error instanceof GuardrailError) return error.violation;
  const pg = ((error as { cause?: unknown })?.cause ?? error) as { constraint?: string };
  switch (pg?.constraint) {
    case "refunds_one_per_order": return { code: "ALREADY_REFUNDED", message: "This order was already refunded." };
    case "refunds_within_payment": return { code: "EXCEEDS_PAYMENT", message: "Refund is more than the amount paid." };
    case "replacements_one_per_order": return { code: "ALREADY_REPLACED", message: "A replacement was already sent." };
    case "orders_no_cancel_after_ship": return { code: "ALREADY_SHIPPED", message: "This order has already shipped." };
    default: return null;
  }
}

export async function loadFacts(tx: Tx | typeof db, orderId: number, lock = false): Promise<OrderFacts | null> {
  const query = tx.select().from(orders).where(eq(orders.id, orderId));
  const [order] = lock ? await query.for("update") : await query;
  if (!order) return null;
  // Separate statements on purpose: after waiting on the lock they see what the other transaction committed.
  const [refund] = await tx.select().from(refunds).where(eq(refunds.orderId, orderId));
  const [replacement] = await tx.select().from(replacements).where(eq(replacements.orderId, orderId));
  return { order, refund: refund ?? null, replacement: replacement ?? null };
}

/** The only code that moves money or changes an order. The caller holds the order row lock. */
async function execute(tx: Tx, facts: OrderFacts, p: { action: Action; amountCents: number | null; decisionId: number; by: string }) {
  const violation = findViolation(facts, p.action, p.amountCents);
  if (violation) throw new GuardrailError(violation);
  const { order } = facts;

  if (p.action === "replacement") {
    await tx.insert(replacements).values({ orderId: order.id, decisionId: p.decisionId, executedBy: p.by });
    return;
  }
  if (p.action === "cancel") {
    const updated = await tx.update(orders).set({ status: "cancelled" })
      .where(and(eq(orders.id, order.id), eq(orders.status, "paid"))).returning({ id: orders.id });
    if (!updated.length) throw new GuardrailError({ code: "ALREADY_SHIPPED", message: `Order ${order.id} can no longer be cancelled.` });
  }
  await tx.insert(refunds).values({
    orderId: order.id,
    paidCents: order.paidCents,
    amountCents: p.action === "cancel" ? order.paidCents : p.amountCents!,
    decisionId: p.decisionId,
    executedBy: p.by,
  });
}

/** Claims the request for a single outcome. Null when it already has one. */
async function closeRequest(tx: Tx, requestId: number) {
  const claimed = await tx.update(requests).set({ status: "done" })
    .where(and(eq(requests.id, requestId), eq(requests.status, "processing"))).returning({ message: requests.message });
  return claimed[0] ?? null;
}

export type ProposalResult =
  | { result: "executed" | "sent_to_human"; reasons: string[] }
  | { result: "refused" | "not_found" | "already_decided"; code: string; message: string };

const NOT_FOUND = (orderId: number) =>
  ({ result: "not_found", code: "ORDER_NOT_FOUND", message: `No order ${orderId} on this customer's account.` }) as const;

/** Entry point for every action the agent wants. Decides between execute, escalate and refuse. */
export async function propose(p: {
  requestId: number; customerId: number; orderId: number; action: Action; amountCents: number | null; reason: string;
}): Promise<ProposalResult> {
  try {
    return await db.transaction(async (tx) => {
      const request = await closeRequest(tx, p.requestId);
      if (!request)
        return { result: "already_decided", code: "ALREADY_DECIDED", message: "This request already has an outcome. Stop here." } as const;

      const facts = await loadFacts(tx, p.orderId, true);
      // Same answer for "does not exist" and "belongs to someone else", so nothing leaks.
      if (!facts || facts.order.customerId !== p.customerId)
        throw new GuardrailError({ code: "ORDER_NOT_FOUND", message: NOT_FOUND(p.orderId).message });

      const amountCents = p.action === "cancel" ? facts.order.paidCents : p.amountCents;
      const violation = findViolation(facts, p.action, amountCents);
      if (violation) throw new GuardrailError(violation);

      const openOrders = await tx.$count(orders, and(eq(orders.customerId, p.customerId), eq(orders.status, "paid")));
      const reasons = [
        ...reasonsForHuman(facts, p.action, amountCents),
        ...unclearIntent({ message: request.message, action: p.action, orderId: p.orderId, amountCents, onlyOpenOrder: openOrders === 1 }),
      ];
      const auto = reasons.length === 0;
      const [decision] = await tx.insert(decisions).values({
        requestId: p.requestId, orderId: p.orderId, action: p.action, amountCents, agentReason: p.reason,
        policyReasons: reasons, status: auto ? "executed" : "pending",
        ...(auto && { decidedBy: "agent", decidedAt: new Date() }),
      }).returning({ id: decisions.id });
      if (auto) await execute(tx, facts, { action: p.action, amountCents, decisionId: decision.id, by: "agent" });
      return { result: auto ? "executed" : "sent_to_human", reasons } as const;
    });
  } catch (error) {
    // The rollback also reopens the request. The agent loop then records the refusal as its outcome.
    const violation = asViolation(error);
    if (!violation) throw error;
    return violation.code === "ORDER_NOT_FOUND" ? NOT_FOUND(p.orderId) : { result: "refused", ...violation };
  }
}

/** Ends a request without executing anything: handed to a person, or refused by a guardrail. */
export async function closeWithoutAction(p: {
  requestId: number; status: "pending" | "refused"; action?: Action; orderId?: number | null;
  amountCents?: number | null; agentReason: string; policyReasons: string[];
}) {
  return db.transaction(async (tx) => {
    if (!(await closeRequest(tx, p.requestId))) return false;
    await tx.insert(decisions).values({
      requestId: p.requestId, orderId: p.orderId ?? null, action: p.action ?? "none", amountCents: p.amountCents ?? null,
      agentReason: p.agentReason, policyReasons: p.policyReasons, status: p.status,
    });
    return true;
  });
}

/** A crashed run must not strand a customer: hand anything stuck to a person. */
export async function rescueStuckRequests() {
  const stuck = await db.select({ id: requests.id }).from(requests)
    .where(and(eq(requests.status, "processing"), lt(requests.createdAt, sql`now() - interval '3 minutes'`)));
  for (const { id } of stuck) {
    await closeWithoutAction({
      requestId: id, status: "pending", agentReason: "The agent did not finish.",
      policyReasons: ["The agent run stopped before reaching a decision."],
    });
    await db.update(agentRuns).set({ status: "failed", error: "Run stopped unexpectedly.", finishedAt: new Date() })
      .where(and(eq(agentRuns.requestId, id), eq(agentRuns.status, "running")));
  }
}

export type ReviewResult = { outcome: "approved" | "rejected" | "blocked" | "conflict" | "missing"; message: string };

/** Reviewer decision. The conditional UPDATE lets one reviewer win; the action runs in the same transaction. */
export async function review(decisionId: number, verdict: "approve" | "reject", reviewer: string, note: string | null): Promise<ReviewResult> {
  return db.transaction(async (tx) => {
    const [claimed] = await tx.update(decisions)
      .set({ status: verdict === "approve" ? "approved" : "rejected", decidedBy: reviewer, decidedAt: new Date(), note })
      .where(and(eq(decisions.id, decisionId), eq(decisions.status, "pending"))).returning();

    if (!claimed) {
      const [current] = await tx.select().from(decisions).where(eq(decisions.id, decisionId));
      return current
        ? { outcome: "conflict", message: `Already ${current.status === "approved" && current.action === "none" ? "handled" : current.status} by ${current.decidedBy ?? "the system"}. Your click changed nothing.` }
        : { outcome: "missing", message: "No such decision." };
    }
    if (verdict === "reject") return { outcome: "rejected", message: "Rejected. Nothing was executed." };
    if (claimed.action === "none") return { outcome: "approved", message: "Marked as handled. No order was changed." };

    try {
      // Nested transaction is a savepoint: a refused action rolls back alone and the refusal is still recorded.
      await tx.transaction(async (inner) => {
        const facts = await loadFacts(inner, claimed.orderId!, true);
        await execute(inner, facts!, { action: claimed.action as Action, amountCents: claimed.amountCents, decisionId, by: reviewer });
      });
      return { outcome: "approved", message: "Approved and executed." };
    } catch (error) {
      const violation = asViolation(error);
      if (!violation) throw error;
      await tx.update(decisions).set({ status: "blocked", blockedReason: violation.message }).where(eq(decisions.id, decisionId));
      return { outcome: "blocked", message: `Not executed. ${violation.message}` };
    }
  });
}
