import { usd } from "@/lib/format";
import type { QueueRow } from "@/lib/queries";

type Decision = NonNullable<QueueRow["decision"]>;
export type Status = Decision["status"] | "processing";

export const STATUS: Record<Status, { label: string; tone: "wait" | "good" | "bad" | "quiet" }> = {
  processing: { label: "Agent working", tone: "quiet" },
  pending: { label: "Needs review", tone: "wait" },
  executed: { label: "Done by agent", tone: "good" },
  approved: { label: "Approved", tone: "good" },
  rejected: { label: "Rejected", tone: "quiet" },
  refused: { label: "Refused by rules", tone: "bad" },
  blocked: { label: "Approved, but blocked", tone: "bad" },
};

/** Closing a request that proposed no action is not an approval. */
export function statusLabel(d?: Pick<Decision, "status" | "action"> | null) {
  if (d?.status === "approved" && d.action === "none") return { label: "Handled", tone: "good" } as const;
  return STATUS[d?.status ?? "processing"];
}

/** The exact effect, in words. Used for the title and for the button that causes it. */
export function effect(d: Pick<Decision, "action" | "orderId" | "amountCents">) {
  switch (d.action) {
    case "refund": return `Refund ${usd(d.amountCents ?? 0)} for order ${d.orderId}`;
    case "cancel": return `Cancel order ${d.orderId}${d.amountCents ? ` and refund ${usd(d.amountCents)}` : ""}`;
    case "replacement": return `Send a replacement for order ${d.orderId}`;
    case "none": return d.orderId ? `Reply needed on order ${d.orderId}` : "Reply needed";
  }
}

export function age(iso: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
