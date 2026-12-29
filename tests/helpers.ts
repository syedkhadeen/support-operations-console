import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { propose } from "../src/lib/actions";
import { db } from "../src/lib/db";
import { customers, decisions, orders, refunds, requests } from "../src/lib/schema";

export const past = new Date(Date.now() - 5 * 86_400_000);
export const LOST = { status: "shipped", shippedAt: past, carrierStatus: "lost" } as const;
export const DELIVERED = { status: "delivered", shippedAt: past, deliveredAt: past } as const;

export async function newOrder(over: Partial<typeof orders.$inferInsert> = {}) {
  const [customer] = await db.insert(customers).values({ name: "Test", email: randomUUID() }).returning();
  const [order] = await db.insert(orders).values({
    id: randomInt(10_000, 2_000_000_000), customerId: customer.id, status: "paid", paidCents: 50_00, placedAt: past,
    items: [{ name: "Thing", qty: 1, priceCents: 50_00 }], ...over,
  }).returning();
  return order;
}
export const newRequest = async (customerId: number, message = "help") =>
  (await db.insert(requests).values({ customerId, message }).returning())[0].id;

export async function ask(order: { id: number; customerId: number }, action: "refund" | "cancel" | "replacement", amountCents: number | null = null, message = `Please ${action} order ${order.id}`) {
  const requestId = await newRequest(order.customerId, message);
  return { requestId, ...(await propose({ requestId, customerId: order.customerId, orderId: order.id, action, amountCents, reason: "test" })) };
}
export const refundsFor = (orderId: number) => db.select().from(refunds).where(eq(refunds.orderId, orderId));
export const decisionFor = async (requestId: number) => (await db.select().from(decisions).where(eq(decisions.requestId, requestId)))[0];
export const orderNow = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0];
