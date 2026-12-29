import assert from "node:assert/strict";
import { test } from "node:test";
import { unclearIntent } from "../src/lib/intent";
import type { Action } from "../src/lib/policy";

const clear = (message: string, action: Action = "refund", over = {}) =>
  unclearIntent({ message, action, orderId: 1054, amountCents: 55_00, onlyOpenOrder: false, ...over }).length === 0;

test("plain requests are clear", () => {
  for (const m of ["Order 1054 never arrived, refund me.", "I want a refund for order 1054.", "Can I get my money back for #1054?",
    "It hasn't come. Please refund the full amount for 1054", "Refund $55 for order 1054", "Refund 55 dollars on 1054"]) assert.ok(clear(m), m);
  for (const m of ["Cancel order 1054, it hasn't shipped.", "Please cancel 1054 and refund me"]) assert.ok(clear(m, "cancel"), m);
  assert.ok(clear("Cancel my order, it hasn't shipped.", "cancel", { onlyOpenOrder: true }));
});

test("everything else needs a person", () => {
  for (const m of ["Where is my parcel? Order 1054", "What is your refund policy for order 1054?", "When will my refund for 1054 arrive?",
    "I don't want a refund for 1054, just send it", "I don’t want a refund for 1054", "Refund or replacement for order 1054",
    "Refund orders 1054 and 1055", "Refund order 1055", "Refund me", "Refund $900 for order 1054", "Refund 1,000 dollars for 1054",
    "Quiero un reembolso del pedido 1054", ""]) assert.ok(!clear(m), m);
  for (const m of ["Do not cancel order 1054", "Please don't cancel 1054", "Cancel my order", "If it is late cancel 1054"]) assert.ok(!clear(m, "cancel"), m);
});
