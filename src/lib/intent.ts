import type { Action } from "./policy";

const ASKS: Record<Action, RegExp> = {
  refund: /\b(refund(ed)?|money back|reimburse(d|ment)?)\b/i,
  cancel: /\bcancel(led|ed|ling|ation)?\b/i,
  replacement: /\b(replace(d|ment)?|exchange)\b/i,
};
// "don't cancel", "do not want a refund". Punctuation ends the phrase, so "never arrived, refund me" still counts.
const NEGATED = /\b(don'?t|do not|not|never|no|without|instead of|stop|undo)\s+(\w+\s+){0,3}(refund|money back|reimburse|cancel)/i;
// Asking about something is not asking for it.
const ENQUIRY = /\b(what|when|where|why|how|whether|if|policy|status|already|maybe|might|unless)\b/i;
const MONEY = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)|\b(\d[\d,]*(?:\.\d{1,2})?)\s?(?:dollars|usd|bucks)\b/gi;

/**
 * Checks the customer's own words, not the model's reading of them. Returns why they are not a clear request
 * for exactly this action. Deliberately strict and English only: a false alarm costs a review, a miss costs money.
 */
export function unclearIntent(p: { message: string; action: Action; orderId: number; amountCents: number | null; onlyOpenOrder: boolean }): string[] {
  const text = p.message.replace(/[‘’]/g, "'");
  const reasons: string[] = [];
  if (!ASKS[p.action].test(text) || NEGATED.test(text) || ENQUIRY.test(text))
    reasons.push(`The message does not clearly ask for a ${p.action === "cancel" ? "cancellation" : p.action}.`);

  // Cancelling refunds the payment, so "cancel and refund me" is one request. Other mixes are not.
  const others = (Object.keys(ASKS) as Action[]).filter((a) => a !== p.action && !(p.action === "cancel" && a === "refund"));
  if (others.some((a) => ASKS[a].test(text))) reasons.push("The message mentions more than one kind of action.");

  const amounts = [...text.matchAll(MONEY)].map((m) => Math.round(Number((m[1] ?? m[2]).replaceAll(",", "")) * 100));
  if (amounts.some((a) => a !== p.amountCents)) reasons.push("The customer named a different amount.");

  const numbers = (text.replace(MONEY, " ").match(/\d{4,}/g) ?? []).map(Number);
  if (numbers.length ? numbers.some((n) => n !== p.orderId) : !(p.action === "cancel" && p.onlyOpenOrder))
    reasons.push("The message does not point to this order alone.");
  return reasons;
}
