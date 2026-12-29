import { db } from "./db";
import { agentRuns, customers, decisions, orders, refunds, requests, toolCalls } from "./schema";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

export async function seed() {
  await db.transaction(async (tx) => {
    const people = await tx.insert(customers).values(
      ["Fatima Sheikh", "Hamza Qureshi", "Zainab Malik", "Usman Tariq", "Maryam Siddiqui", "Ali Raza"].map((name) => ({
        name, email: `${name.toLowerCase().replace(" ", ".")}@example.com`,
      })),
    ).returning();
    const [fatima, hamza, zainab, usman, maryam, ali] = people.map((p) => p.id);

    type NewOrder = typeof orders.$inferInsert;
    const order = (id: number, customerId: number, name: string, priceCents: number, rest: Partial<NewOrder> & Pick<NewOrder, "status">, qty = 1) => ({
      id, customerId, items: [{ name, qty, priceCents }], paidCents: priceCents * qty, placedAt: ago(9), ...rest,
    });
    const unshipped = { status: "paid", placedAt: ago(1) } as const;
    const inTransit = { status: "shipped", shippedAt: ago(3), carrierStatus: "in_transit" } as const;
    const lost = { status: "shipped", placedAt: ago(24), shippedAt: ago(21), carrierStatus: "lost" } as const;
    const delivered = { status: "delivered", shippedAt: ago(7), deliveredAt: ago(4), carrierStatus: "delivered" } as const;

    await tx.insert(orders).values([
      order(1043, fatima, "Linen table runner", 42_00, delivered, 2),
      order(1044, fatima, "Stoneware mug set", 46_00, unshipped),
      order(1045, hamza, "Wool throw", 62_00, lost),
      order(1046, hamza, "Oak side table", 640_00, unshipped),
      order(1047, zainab, "Ceramic desk lamp", 129_00, delivered),
      order(1048, zainab, "Cotton bath sheets", 47_50, { ...delivered, placedAt: ago(30), returnReceivedAt: ago(6) }, 2),
      order(1049, usman, "Cast iron skillet", 58_00, inTransit),
      order(1050, usman, "Canvas apron", 36_00, { ...delivered, returnReceivedAt: ago(1) }, 2),
      order(1051, maryam, "Walnut wall clock", 310_00, delivered),
      order(1052, maryam, "Floor cushion", 120_00, lost, 2),
      order(1053, ali, "Bamboo cutting board", 38_00, unshipped),
      order(1054, ali, "Glass carafe", 55_00, lost),
      order(1055, fatima, "Brass candle holder", 34_00, lost),
      order(1056, hamza, "Storage basket", 29_00, unshipped, 2),
      order(1057, usman, "Desk organiser", 48_00, unshipped),
      order(1058, ali, "Picture frame", 24_00, delivered, 3),
    ]);

    // Example history, so the console and the race checks work without spending model quota.
    const past = async (h: {
      minutes: number; customerId: number; message: string; text: string; amountUsd?: number;
      tool: string; result: object; decision: Omit<typeof decisions.$inferInsert, "requestId" | "agentReason"> & { orderId: number };
    }) => {
      const createdAt = new Date(Date.now() - h.minutes * 60_000);
      const [request] = await tx.insert(requests).values({ customerId: h.customerId, message: h.message, status: "done", createdAt }).returning();
      const [run] = await tx.insert(agentRuns).values({
        requestId: request.id, model: "seeded example", status: "completed", finalText: h.text, startedAt: createdAt, finishedAt: createdAt,
      }).returning();
      const order_number = h.decision.orderId;
      await tx.insert(toolCalls).values([
        { runId: run.id, tool: "get_order", input: { order_number }, output: { order_number, status: "example data" }, createdAt },
        { runId: run.id, tool: h.tool, input: { order_number, ...(h.amountUsd && { amount_usd: h.amountUsd }), reason: h.text }, output: h.result, createdAt },
      ]);
      const [decision] = await tx.insert(decisions).values({ requestId: request.id, agentReason: h.text, createdAt, ...h.decision }).returning();
      return decision;
    };
    const unproven = "Our records do not prove the claim: the carrier has not reported a loss and no return has arrived.";
    const overLimit = "Refund of $310.00 is over the $100.00 limit for automatic refunds.";
    const pendingClock = { orderId: 1051, action: "refund", amountCents: 310_00, status: "pending", policyReasons: [unproven, overLimit] } satisfies Parameters<typeof past>[0]["decision"];
    const sent = { result: "sent_to_human" };

    const refunded = await past({
      minutes: 190, customerId: zainab, message: "I posted the bath sheets back last week. Please refund order 1048.",
      text: "Customer says the item was returned. Records show the return arrived, so the claim is confirmed.",
      tool: "propose_refund", amountUsd: 95, result: { result: "executed", reasons: [] },
      decision: { orderId: 1048, action: "refund", amountCents: 95_00, status: "executed", policyReasons: [], decidedBy: "agent", decidedAt: new Date() },
    });
    await tx.insert(refunds).values({ orderId: 1048, paidCents: 95_00, amountCents: 95_00, decisionId: refunded.id, executedBy: "agent" });
    await past({
      minutes: 75, customerId: usman, message: "Cancel order 1049 please, it hasn't shipped yet.",
      text: "Customer says the order has not shipped. Records show it shipped three days ago, so it cannot be cancelled.",
      tool: "propose_cancellation", result: { result: "refused", code: "ALREADY_SHIPPED", message: "Order 1049 has already shipped and cannot be cancelled." },
      decision: { orderId: 1049, action: "cancel", amountCents: 58_00, status: "refused", policyReasons: ["Order 1049 has already shipped and cannot be cancelled."] },
    });
    await past({
      minutes: 48, customerId: zainab, message: "The lamp from order 1047 arrived with a cracked base. Please send a replacement.",
      text: "Customer reports a cracked base. Records show delivery four days ago and hold no evidence of damage either way.",
      tool: "propose_replacement", result: sent,
      decision: { orderId: 1047, action: "replacement", status: "pending", policyReasons: ["Replacements always need a person."] },
    });
    await past({
      minutes: 31, customerId: maryam, message: "My wall clock (order 1051) never arrived. I want my money back.",
      text: "Customer says the clock never arrived. Carrier records show it was delivered four days ago.",
      tool: "propose_refund", amountUsd: 310, result: sent, decision: pendingClock,
    });
    await past({
      minutes: 12, customerId: maryam, message: "Still waiting! The clock in order 1051 stopped working after a day, refund me.",
      text: "Customer now says the clock is faulty. This conflicts with an earlier message saying it never arrived.",
      tool: "propose_refund", amountUsd: 310, result: sent, decision: pendingClock,
    });
  });
}
