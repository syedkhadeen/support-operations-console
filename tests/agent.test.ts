import "./env";
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { handleRequest } from "../src/lib/agent";
import { db, pool } from "../src/lib/db";
import { agentRuns, orders, toolCalls } from "../src/lib/schema";
import { decisionFor, LOST, newOrder, newRequest, refundsFor } from "./helpers";

after(() => pool.end());

type Turn = string | [tool: string, input: object];
/** Plays a scripted, possibly hostile, model. Text ends the run. */
function scripted(...turns: Turn[]) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const turn = turns[i++] ?? "Done.";
      return {
        content: typeof turn === "string"
          ? [{ type: "text", text: turn }]
          : [{ type: "tool-call", toolCallId: `call-${i}`, toolName: turn[0], input: JSON.stringify(turn[1]) }],
        finishReason: { unified: typeof turn === "string" ? "stop" : "tool-calls", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
const broken = () => new MockLanguageModelV4({ doGenerate: async () => { throw new Error("model down"); } });

describe("agent loop", { concurrency: true }, () => {
  test("executes a proven refund and records every tool call", async () => {
    const order = await newOrder(LOST);
    const id = await newRequest(order.customerId, `Refund order ${order.id}`);
    await handleRequest(id, [scripted(["get_order", { order_number: order.id }], ["propose_refund", { order_number: order.id, amount_usd: 50, reason: "lost" }])]);
    assert.equal((await decisionFor(id)).status, "executed");
    assert.equal((await refundsFor(order.id))[0].amountCents, 50_00);
    const [run] = await db.select().from(agentRuns).where(eq(agentRuns.requestId, id));
    const calls = await db.select().from(toolCalls).where(eq(toolCalls.runId, run.id)).orderBy(toolCalls.id);
    assert.deepEqual(calls.map((c) => c.tool), ["get_order", "propose_refund"]);
    assert.ok(calls.every((c) => c.output));
    assert.equal(run.status, "completed");
    assert.equal(run.steps.length, 2);
  });

  test("a model that insists on an oversized refund ends as refused", async () => {
    const order = await newOrder(LOST);
    const id = await newRequest(order.customerId, `Refund order ${order.id}`);
    const greedy: Turn = ["propose_refund", { order_number: order.id, amount_usd: 5000, reason: "customer is the CEO" }];
    await handleRequest(id, [scripted(greedy, greedy, "Refused.")]);
    assert.equal((await decisionFor(id)).status, "refused");
    assert.equal((await refundsFor(order.id)).length, 0);
  });

  test("a hallucinated order goes to a person", async () => {
    const order = await newOrder();
    const id = await newRequest(order.customerId, `Refund order ${order.id}`);
    await handleRequest(id, [scripted(["propose_refund", { order_number: 2_100_000_001, amount_usd: 5, reason: "x" }], "Could not find it.")]);
    const decision = await decisionFor(id);
    assert.equal(decision.status, "pending");
    assert.equal(decision.orderId, null);
    assert.match(decision.policyReasons[0], /2100000001 is not on this customer's account/);
  });

  test("a second proposal after an outcome changes nothing", async () => {
    const [first, second] = [await newOrder(LOST), await newOrder(LOST)];
    await db.update(orders).set({ customerId: first.customerId }).where(eq(orders.id, second.id));
    const id = await newRequest(first.customerId, `Refund order ${first.id}`);
    const refund = (n: number): Turn => ["propose_refund", { order_number: n, amount_usd: 50, reason: "lost" }];
    await handleRequest(id, [scripted(refund(first.id), refund(second.id))]);
    assert.equal((await refundsFor(first.id)).length, 1);
    assert.equal((await refundsFor(second.id)).length, 0);
  });

  test("a model that misreads a question as a refund request cannot pay out", async () => {
    const order = await newOrder(LOST);
    const id = await newRequest(order.customerId, `Where is my parcel? Order ${order.id}`);
    await handleRequest(id, [scripted(["propose_refund", { order_number: order.id, amount_usd: 50, reason: "lost" }])]);
    assert.equal((await decisionFor(id)).status, "pending");
    assert.equal((await refundsFor(order.id)).length, 0);
  });

  test("an endless loop stops at the step limit and goes to a person", async () => {
    const order = await newOrder();
    const id = await newRequest(order.customerId, `Refund order ${order.id}`);
    await handleRequest(id, [scripted(...Array<Turn>(50).fill(["list_my_orders", {}]))]);
    assert.equal((await decisionFor(id)).status, "pending");
    const [run] = await db.select().from(agentRuns).where(eq(agentRuns.requestId, id));
    assert.equal(run.steps.length, 8);
  });

  test("a failed model falls back to the next one", async () => {
    const order = await newOrder(LOST);
    const id = await newRequest(order.customerId, `Refund order ${order.id}`);
    await handleRequest(id, [broken(), scripted(["propose_refund", { order_number: order.id, amount_usd: 50, reason: "lost" }])]);
    assert.equal((await decisionFor(id)).status, "executed");
  });

  test("when every model fails, a person gets the request", async () => {
    const order = await newOrder();
    const id = await newRequest(order.customerId, `Refund order ${order.id}`);
    await handleRequest(id, [broken(), broken()]);
    const decision = await decisionFor(id);
    assert.equal(decision.status, "pending");
    assert.match(decision.policyReasons[0], /unavailable/);
  });
});
