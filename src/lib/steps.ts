import { usd } from "./format";
import type { toolCalls } from "./schema";

/** One tool call in words a reviewer can use. Runs on the server, so raw tool data and error text never reach the browser. */
export function describeStep(step: Pick<typeof toolCalls.$inferSelect, "tool" | "input" | "output">, working: boolean): { did: string; result: string } {
  const input = step.input as { order_number?: number | null; amount_usd?: number };
  const output = step.output as { result?: string; message?: string; error?: string } | unknown[] | null;
  const order = `order ${input.order_number}`;
  const did = {
    list_my_orders: "Listed the customer's orders",
    get_order: `Looked up ${order}`,
    propose_refund: `Proposed refunding ${usd(Math.round((input.amount_usd ?? 0) * 100))} for ${order}`,
    propose_cancellation: `Proposed cancelling ${order}`,
    propose_replacement: `Proposed a replacement for ${order}`,
    escalate: "Asked for a person",
  }[step.tool] ?? "Took another step";

  if (!output) return { did, result: working ? "In progress" : "Did not finish" };
  if (Array.isArray(output)) return { did, result: output.length === 1 ? "1 order found" : `${output.length} orders found` };
  if (step.tool === "get_order" && !output.result && !output.error) return { did, result: "Found" };
  const result = {
    executed: "Allowed by store rules, and done",
    sent_to_human: "Sent to a reviewer",
    refused: `Refused. ${output.message ?? ""}`,
    not_found: "Not on this customer's account",
    already_decided: "Ignored, because the request already had an outcome",
  }[output.result ?? ""] ?? "This step failed";
  return { did, result };
}
