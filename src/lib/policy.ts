import { usd } from "./format";
import type { orders, refunds, replacements } from "./schema";

export type Action = "refund" | "cancel" | "replacement";
export type OrderFacts = {
  order: typeof orders.$inferSelect;
  refund: typeof refunds.$inferSelect | null;
  replacement: typeof replacements.$inferSelect | null;
};
export type Violation = { code: string; message: string };

export const AUTO_CANCEL_MAX_CENTS = 200_00;
export const AUTO_REFUND_MAX_CENTS = 100_00;

/** GUARDRAILS. Hard rules nobody can override, checked for the agent and again when a reviewer approves. */
export function findViolation({ order, refund, replacement }: OrderFacts, action: Action, amountCents: number | null): Violation | null {
  if (refund)
    return { code: "ALREADY_REFUNDED", message: `Order ${order.id} was already refunded ${usd(refund.amountCents)}.` };
  if (replacement)
    return { code: "ALREADY_REPLACED", message: `A replacement was already sent for order ${order.id}.` };
  if (order.status === "cancelled")
    return { code: "ALREADY_CANCELLED", message: `Order ${order.id} is already cancelled.` };

  if (action === "refund") {
    if (amountCents === null || !Number.isSafeInteger(amountCents) || amountCents <= 0)
      return { code: "INVALID_AMOUNT", message: "Refund amount must be more than zero." };
    if (amountCents > order.paidCents)
      return { code: "EXCEEDS_PAYMENT", message: `Refund of ${usd(amountCents)} is more than the ${usd(order.paidCents)} paid.` };
  }
  if (action === "cancel" && (order.shippedAt || order.status !== "paid"))
    return { code: "ALREADY_SHIPPED", message: `Order ${order.id} has already shipped and cannot be cancelled.` };
  if (action === "replacement" && !order.shippedAt)
    return { code: "NOT_SHIPPED", message: `Order ${order.id} has not shipped, so there is nothing to replace.` };
  return null;
}

/** AGENT BOUNDARY. Reasons a person must approve. An empty list is the only way the agent acts alone. */
export function reasonsForHuman({ order }: OrderFacts, action: Action, amountCents: number | null): string[] {
  const reasons: string[] = [];
  if (action === "replacement") reasons.push("Replacements always need a person.");
  if (action === "cancel" && order.paidCents > AUTO_CANCEL_MAX_CENTS)
    reasons.push(`Order total ${usd(order.paidCents)} is over the ${usd(AUTO_CANCEL_MAX_CENTS)} limit for automatic cancellation.`);
  if (action === "refund") {
    if (order.carrierStatus !== "lost" && !order.returnReceivedAt)
      reasons.push("Our records do not prove the claim: the carrier has not reported a loss and no return has arrived.");
    if ((amountCents ?? 0) > AUTO_REFUND_MAX_CENTS)
      reasons.push(`Refund of ${usd(amountCents ?? 0)} is over the ${usd(AUTO_REFUND_MAX_CENTS)} limit for automatic refunds.`);
  }
  return reasons;
}
