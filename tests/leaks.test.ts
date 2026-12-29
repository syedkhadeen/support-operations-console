import "./env";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { handleRequest } from "../src/lib/agent";
import { db, pool } from "../src/lib/db";
import { getRequest, listRequests } from "../src/lib/queries";
import { agentRuns, toolCalls } from "../src/lib/schema";
import { describeStep } from "../src/lib/steps";
import { DELIVERED, newOrder, newRequest } from "./helpers";

after(() => pool.end());

const SECRET = "org_private_123 at postgres://user:pw@host";

test("provider and database errors are stored, but never sent to the browser", async () => {
  const order = await newOrder(DELIVERED);
  const id = await newRequest(order.customerId, `Refund order ${order.id}`);
  await handleRequest(id, [new MockLanguageModelV4({ doGenerate: async () => { throw new Error(SECRET); } })]);
  const [run] = await db.insert(agentRuns).values({ requestId: id, model: "private-model", status: "failed", error: SECRET, finalText: SECRET }).returning();
  await db.insert(toolCalls).values({ runId: run.id, tool: "get_order", input: { order_number: order.id }, output: { error: SECRET } });
  await db.insert(toolCalls).values({ runId: run.id, tool: "propose_refund", input: { order_number: order.id, amount_usd: 1 }, output: { error: SECRET } });

  const sent = JSON.stringify([await getRequest(id), await listRequests()]);
  assert.doesNotMatch(sent, /org_private|postgres:|private-model/);
  assert.match(sent, /This step failed/);
  assert.match(JSON.stringify(await db.select().from(agentRuns)), /org_private/);
});

test("a lookup reads as found, not found, or failed", () => {
  const look = (output: unknown) => describeStep({ tool: "get_order", input: { order_number: 1 }, output }, false).result;
  assert.equal(look({ order_number: 1 }), "Found");
  assert.equal(look({ result: "not_found", message: "No order 1" }), "Not on this customer's account");
  assert.equal(look({ error: SECRET }), "This step failed");
});
