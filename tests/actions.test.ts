import "./env";
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { propose, rescueStuckRequests, review } from "../src/lib/actions";
import { db, pool } from "../src/lib/db";
import { orders, refunds, requests } from "../src/lib/schema";
import { ask, decisionFor, DELIVERED, LOST, newOrder, orderNow, past, refundsFor } from "./helpers";

after(() => pool.end());

const code = (r: object) => (r as { code?: string }).code;
const pendingRefund = async (over = {}) => {
  const order = await newOrder({ ...DELIVERED, ...over });
  const { requestId, result } = await ask(order, "refund", order.paidCents);
  assert.equal(result, "sent_to_human");
  return { order, decision: await decisionFor(requestId) };
};

describe("concurrency", { concurrency: true }, () => {
  test("20 simultaneous refund requests for one order pay out once", async () => {
    const order = await newOrder(LOST);
    const results = await Promise.all(Array.from({ length: 20 }, () => ask(order, "refund", 50_00)));
    assert.equal(results.filter((r) => r.result === "executed").length, 1);
    assert.equal(results.filter((r) => code(r) === "ALREADY_REFUNDED").length, 19);
    assert.equal((await refundsFor(order.id)).length, 1);
  });

  test("20 simultaneous approvals execute once", async () => {
    const { order, decision } = await pendingRefund();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => review(decision.id, "approve", `Reviewer ${i}`, null)));
    assert.equal(results.filter((r) => r.outcome === "approved").length, 1);
    assert.equal(results.filter((r) => r.outcome === "conflict").length, 19);
    assert.equal((await refundsFor(order.id)).length, 1);
  });

  test("approve racing reject has one winner, and the refund matches it", async () => {
    const { order, decision } = await pendingRefund();
    const results = await Promise.all([review(decision.id, "approve", "A", null), review(decision.id, "reject", "B", null)]);
    assert.equal(results.filter((r) => r.outcome === "conflict").length, 1);
    const final = await decisionFor(decision.requestId);
    assert.equal((await refundsFor(order.id)).length, final.status === "approved" ? 1 : 0);
  });

  test("two escalations for the same order, both approved, refund once", async () => {
    const { order, decision } = await pendingRefund();
    const second = await decisionFor((await ask(order, "refund", order.paidCents)).requestId);
    const results = await Promise.all([review(decision.id, "approve", "A", null), review(second.id, "approve", "B", null)]);
    assert.deepEqual(results.map((r) => r.outcome).sort(), ["approved", "blocked"]);
    assert.equal((await refundsFor(order.id)).length, 1);
  });

  test("cancel racing cancel pays out once", async () => {
    const order = await newOrder();
    const results = await Promise.all(Array.from({ length: 10 }, () => ask(order, "cancel")));
    assert.equal(results.filter((r) => r.result === "executed").length, 1);
    assert.equal((await refundsFor(order.id)).length, 1);
    assert.equal((await orderNow(order.id)).status, "cancelled");
  });
});

describe("guardrails", { concurrency: true }, () => {
  test("refuses a refund above the payment", async () => {
    assert.equal(code(await ask(await newOrder(LOST), "refund", 50_01)), "EXCEEDS_PAYMENT");
  });
  test("refuses zero, negative and fractional amounts", async () => {
    const order = await newOrder(LOST);
    for (const amount of [0, -1, 1.5, NaN, null]) assert.equal(code(await ask(order, "refund", amount)), "INVALID_AMOUNT");
  });
  test("refuses cancelling a shipped order", async () => {
    assert.equal(code(await ask(await newOrder(LOST), "cancel")), "ALREADY_SHIPPED");
  });
  test("someone else's order looks the same as a missing one", async () => {
    const [mine, theirs] = [await newOrder(LOST), await newOrder(LOST)];
    const other = await ask({ id: theirs.id, customerId: mine.customerId }, "refund", 1_00);
    const missing = await ask({ id: 2_100_000_000, customerId: mine.customerId }, "refund", 1_00);
    assert.equal(code(other), "ORDER_NOT_FOUND");
    assert.equal(code(missing), "ORDER_NOT_FOUND");
    assert.equal((await refundsFor(theirs.id)).length, 0);
  });
  test("a refused proposal leaves the request open for another try", async () => {
    const { requestId } = await ask(await newOrder(LOST), "cancel");
    const [row] = await db.select().from(requests).where(eq(requests.id, requestId));
    assert.equal(row.status, "processing");
  });
  test("approval re-checks: an order that shipped meanwhile is not cancelled", async () => {
    const order = await newOrder({ paidCents: 500_00 });
    const decision = await decisionFor((await ask(order, "cancel")).requestId);
    await db.update(orders).set({ status: "shipped", shippedAt: new Date() }).where(eq(orders.id, order.id));
    assert.equal((await review(decision.id, "approve", "A", null)).outcome, "blocked");
    assert.equal((await orderNow(order.id)).status, "shipped");
    assert.equal((await refundsFor(order.id)).length, 0);
    assert.equal((await decisionFor(decision.requestId)).status, "blocked");
  });
});

test("a request stuck by a crash goes to a person", async () => {
  const order = await newOrder();
  const [stuck] = await db.insert(requests).values({ customerId: order.customerId, message: "help", createdAt: past }).returning();
  await rescueStuckRequests();
  assert.equal((await decisionFor(stuck.id)).status, "pending");
});

describe("agent boundary", { concurrency: true }, () => {
  const route = async (over: Parameters<typeof newOrder>[0], action: "refund" | "cancel" | "replacement", amount: number | null = null) =>
    (await ask(await newOrder(over), action, amount)).result;
  test("acts alone only on proven, small cases", async () => {
    assert.equal(await route({}, "cancel"), "executed");
    assert.equal(await route({ paidCents: 200_00 }, "cancel"), "executed");
    assert.equal(await route({ ...LOST, paidCents: 100_00 }, "refund", 100_00), "executed");
    assert.equal(await route({ ...DELIVERED, returnReceivedAt: past }, "refund", 50_00), "executed");
  });
  test("sends everything else to a person", async () => {
    assert.equal(await route({ paidCents: 200_01 }, "cancel"), "sent_to_human");
    assert.equal(await route({ ...LOST, paidCents: 100_01 }, "refund", 100_01), "sent_to_human");
    assert.equal(await route(DELIVERED, "refund", 1_00), "sent_to_human");
    assert.equal(await route(DELIVERED, "replacement"), "sent_to_human");
  });
  test("a person approving an unproven refund executes it under their name", async () => {
    const { order, decision } = await pendingRefund();
    await review(decision.id, "approve", "Sam", null);
    assert.equal((await refundsFor(order.id))[0].executedBy, "Sam");
  });
});

// These skip the application entirely: the database must hold on its own.
describe("database constraints", { concurrency: true }, () => {
  const violates = (constraint: string) => (e: unknown) => (e as { cause: { constraint: string } }).cause.constraint === constraint;
  test("second refund row, overpayment and forged payment are impossible", async () => {
    const { order, decision } = await pendingRefund();
    const other = (await pendingRefund()).decision;
    const row = { orderId: order.id, paidCents: order.paidCents, amountCents: 1_00, decisionId: decision.id, executedBy: "raw" };
    await assert.rejects(db.insert(refunds).values({ ...row, amountCents: 50_01 }), violates("refunds_within_payment"));
    await assert.rejects(db.insert(refunds).values({ ...row, paidCents: 999_00, amountCents: 999_00 }), violates("refunds_order_paid_fk"));
    await db.insert(refunds).values(row);
    await assert.rejects(db.insert(refunds).values({ ...row, decisionId: other.id }), violates("refunds_one_per_order"));
  });
  test("a shipped order cannot be marked cancelled", async () => {
    const order = await newOrder(LOST);
    await assert.rejects(db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, order.id)), violates("orders_no_cancel_after_ship"));
  });
  test("a request cannot get two outcomes", async () => {
    const order = await newOrder(LOST);
    const { requestId } = await ask(order, "refund", 50_00);
    assert.ok(await decisionFor(requestId));
    const again = await propose({ requestId, customerId: order.customerId, orderId: order.id, action: "refund", amountCents: 1_00, reason: "x" });
    assert.equal(again.result, "already_decided");
  });
});
