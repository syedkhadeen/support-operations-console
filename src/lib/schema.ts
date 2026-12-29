import { sql } from "drizzle-orm";
import {
  bigint, check, foreignKey, index, integer, jsonb, pgEnum, pgTable, serial, text, timestamp, unique, varchar,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const orderStatus = pgEnum("order_status", ["paid", "shipped", "delivered", "cancelled"]);
export const actionType = pgEnum("action_type", ["refund", "cancel", "replacement", "none"]);
export const requestStatus = pgEnum("request_status", ["processing", "done"]);
export const runStatus = pgEnum("run_status", ["running", "completed", "failed"]);
export const decisionStatus = pgEnum("decision_status", [
  "executed", // policy let the agent act alone
  "refused", // a guardrail stopped it, nobody can approve it
  "pending", // waiting for a reviewer
  "approved", // reviewer approved and the action ran
  "rejected", // reviewer said no
  "blocked", // reviewer approved, but a guardrail stopped it at execution time
]);

export type OrderItem = { name: string; qty: number; priceCents: number };
export type AgentStep = { step: number; reasoning: string | null; text: string | null; finishReason: string };

export const customers = pgTable("customers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
});

export const reviewers = pgTable("reviewers", {
  username: text("username").primaryKey(),
  name: text("name").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
});

// Layout required by rate-limiter-flexible.
export const rateLimits = pgTable("rate_limits", {
  key: varchar("key", { length: 255 }).primaryKey(),
  points: integer("points").notNull().default(0),
  expire: bigint("expire", { mode: "number" }),
});

export const orders = pgTable("orders", {
  id: integer("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  status: orderStatus("status").notNull(),
  items: jsonb("items").$type<OrderItem[]>().notNull(),
  paidCents: integer("paid_cents").notNull(),
  carrierStatus: text("carrier_status"),
  placedAt: at("placed_at").notNull(),
  shippedAt: at("shipped_at"),
  deliveredAt: at("delivered_at"),
  returnReceivedAt: at("return_received_at"),
}, (t) => [
  // Target of the composite foreign key on refunds.
  unique("orders_id_paid_key").on(t.id, t.paidCents),
  check("orders_paid_positive", sql`${t.paidCents} > 0`),
  check("orders_no_cancel_after_ship", sql`${t.status} <> 'cancelled' OR ${t.shippedAt} IS NULL`),
]);

export const requests = pgTable("requests", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  message: text("message").notNull(),
  status: requestStatus("status").notNull().default("processing"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const agentRuns = pgTable("agent_runs", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull().references(() => requests.id),
  model: text("model").notNull(),
  status: runStatus("status").notNull().default("running"),
  steps: jsonb("steps").$type<AgentStep[]>().notNull().default([]),
  finalText: text("final_text"),
  error: text("error"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  startedAt: at("started_at").notNull().defaultNow(),
  finishedAt: at("finished_at"),
}, (t) => [index("agent_runs_request_idx").on(t.requestId), index("agent_runs_started_idx").on(t.startedAt)]);

export const toolCalls = pgTable("tool_calls", {
  id: serial("id").primaryKey(),
  runId: integer("run_id").notNull().references(() => agentRuns.id),
  tool: text("tool").notNull(),
  input: jsonb("input").$type<unknown>().notNull(),
  output: jsonb("output").$type<unknown>(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("tool_calls_run_idx").on(t.runId)]);

// Exactly one per request: what was proposed, how policy routed it, and how it ended.
export const decisions = pgTable("decisions", {
  id: serial("id").primaryKey(),
  requestId: integer("request_id").notNull().unique().references(() => requests.id),
  orderId: integer("order_id").references(() => orders.id),
  action: actionType("action").notNull(),
  amountCents: integer("amount_cents"),
  agentReason: text("agent_reason").notNull(),
  policyReasons: jsonb("policy_reasons").$type<string[]>().notNull(),
  status: decisionStatus("status").notNull(),
  decidedBy: text("decided_by"),
  decidedAt: at("decided_at"),
  note: text("note"),
  blockedReason: text("blocked_reason"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("decisions_order_idx").on(t.orderId)]);

export const refunds = pgTable("refunds", {
  id: serial("id").primaryKey(),
  // UNIQUE is the double-refund guarantee: a second row for an order cannot exist.
  orderId: integer("order_id").notNull().unique("refunds_one_per_order"),
  // Pinned to orders.paid_cents by the composite key, so the CHECK compares against the real payment.
  paidCents: integer("paid_cents").notNull(),
  amountCents: integer("amount_cents").notNull(),
  decisionId: integer("decision_id").notNull().unique().references(() => decisions.id),
  executedBy: text("executed_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: "refunds_order_paid_fk", columns: [t.orderId, t.paidCents], foreignColumns: [orders.id, orders.paidCents] }),
  check("refunds_within_payment", sql`${t.amountCents} > 0 AND ${t.amountCents} <= ${t.paidCents}`),
]);

export const replacements = pgTable("replacements", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().unique("replacements_one_per_order").references(() => orders.id),
  decisionId: integer("decision_id").notNull().unique().references(() => decisions.id),
  executedBy: text("executed_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
});
