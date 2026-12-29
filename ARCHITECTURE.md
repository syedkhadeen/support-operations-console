# Architecture

The store's rule is that a wrong refund is much worse than an unnecessary escalation. So the model has no authority. It investigates and **proposes**; application code decides; Postgres makes the worst outcomes impossible even if that code is wrong.

```
request ─> agent loop (LLM picks tools) ─> propose() ─┬─ violates a hard rule ─> refused
                                                      ├─ proven and small ─────> execute()
                                                      └─ everything else ──────> reviewer ─> review() ─> execute()
```

One Next.js application serves the console, the API and the agent, backed by one Postgres database.

## Agent boundary

| Action | The agent acts alone only when | Otherwise |
|---|---|---|
| Cancel | The order has not shipped and cost $200 or less | Human |
| Refund | Our records prove the claim (carrier reports it lost, or the return arrived) and it is $100 or less | Human |
| Both | The customer's own words clearly ask for that one action on that order | Human |
| Replacement | Never | Human |

The test for autonomy is evidence, not confidence. "It arrived damaged" is a claim that no record can confirm, so a person decides, whatever the model thinks.

**How it is enforced.** The agent's tools call `propose()`. There is no tool that executes. `propose()` locks the order, then applies three pure functions:

- `findViolation` holds the hard rules. Neither the agent nor a reviewer can override them.
- `reasonsForHuman` checks our records and the money limits.
- `unclearIntent` checks the customer's message itself, not the model's reading of it. Questions, negations, mixed requests, other order numbers and different amounts all count as unclear.

The last two return why a person is needed. An empty list from both is the only route to automatic execution.

`execute()` is the only function that writes refunds, cancellations or replacements. It checks `findViolation` again, so an approval given on a stale screen is still tested against current data. Rewriting the prompt, or a customer injecting instructions into it, changes what is proposed but not what is allowed.

**What this does not cover.** The intent check is a strict set of English patterns, not understanding. It sends some clear requests, and all other languages, to a person. A sentence that uses the right words with another meaning could still pass, but only where records prove the claim and within the limits above. An evaluation set of real messages is how I would measure both.

## Tool design

| Tool | Purpose |
|---|---|
| `list_my_orders`, `get_order` | Read the customer's own orders |
| `propose_refund`, `propose_cancellation`, `propose_replacement` | Submit an action to policy |
| `escalate` | Hand over to a person |

- **Identity is not a parameter.** Tools are built per request around the customer ID the server already knows. The model has no field in which to name another customer.
- **Narrow tools, not a query tool.** Each has a small Zod schema, so malformed input is rejected before it reaches our code, and each call makes a readable audit record.
- **Results say what happened.** `executed`, `sent_to_human` and `refused` come back with a reason, which is stored in the trace.
- **Every step is a tool call.** The model chooses which tool, but cannot end by chatting. In testing, a smaller fallback model did exactly that and left reviewers without a proposal.
- **One outcome per request.** The first proposal that is executed, escalated or refused ends the run. Later proposals are rejected.

## Failure handling

| Case | Result |
|---|---|
| Hallucinated order ID | "No order on this customer's account", then a human |
| Someone else's order | The same answer, so existence is not leaked |
| Refund above the payment | Refused by `findViolation`; also blocked by a database `CHECK` |
| Order already refunded | Refused; also blocked by `UNIQUE (order_id)` |
| Order ships while awaiting approval | Approval is recorded as **blocked** with the reason; nothing executes |
| Model error or quota exhausted | Two more models try, each with its own quota, then a human |
| A tool or the database fails | The full error is stored or logged. The model and the browser get a plain message |
| Model misreads a question as a refund request | `unclearIntent` sends it to a human |
| Model loops, or stops without acting | Eight-step limit, then a human |
| Server dies during a run | Requests stuck for three minutes go to a human the next time the queue is read |

## Concurrency

- **Double refund.** `refunds.order_id` is unique. Row locks make the loser fail with a clear message; the constraint makes a second row impossible.
- **Double approval.** `UPDATE decisions … WHERE id = $1 AND status = 'pending'` has one winner. The action runs in the same transaction, so "approved" and "executed" cannot disagree. The loser gets HTTP 409 and the current state.
- **Cancel against refund.** Cancelling writes its refund to the same table under the same lock, so the two cannot both pay out.
- **Console.** It polls every two seconds, never shows an optimistic result, and disables a proposal that has become invalid before anyone clicks. If the connection drops, it says so and disables both decisions until fresh data arrives.

## Design decisions

**1. One refund per order, enforced by a unique constraint.**
Alternatives: several partial refunds checked against a running total, or an idempotency key per request. A running total needs a trigger or serializable isolation, and an idempotency key does not stop two *different* requests for the same order. The unique constraint is simple enough to verify by reading one line. The cost is that a second partial refund is impossible, which I would revisit with a refund ledger.

**2. Policy in code, with the model only proposing.**
Alternatives: approval rules in the prompt, or an agent framework's tool-approval hook. A prompt is a request, not a control. A framework hook pauses the loop, but would leave the rule inside the agent runtime, where the reviewer's path would not pass through it. Here both paths share the same functions.

**3. A `decisions` table separate from requests and runs.**
Alternative: status columns on the request. A single row per request, holding what was proposed, why policy routed it, who decided and how it ended, gives the concurrency guard one row to update and the auditor one row to read. Refunds link back to it.

## Traceability

`requests` → `agent_runs` (model, tokens, reasoning per step, errors) → `tool_calls` (input and output) → `decisions` → `refunds` / `replacements`. A tool call is written before it executes, so a crash still shows what was attempted. The README has a query that rebuilds one request.

## Build or buy

| Area | Here | In production |
|---|---|---|
| Agent loop | Vercel AI SDK `generateText`: the loop is bought, tools and policy are built | Keep |
| Background work | Next.js `after()`, plus the stuck-request rescue | A durable queue such as Inngest, SQS or pg-boss, with retries |
| Model | Groq, with two more open models for fallback | A paid tier, chosen with an evaluation set of real requests |
| Observability | Trace tables in Postgres | OpenTelemetry to Langfuse or Datadog, with alerts on escalation and refusal rates |
| Logging | `console.error` with request and run IDs, read in the Vercel log view | Structured JSON logs (pino) in a searchable store, with customer text redacted |
| Infrastructure | Vercel and Neon: no servers to run, and Postgres does the locking | The same until agent runs outgrow function time limits, then a separate worker service |
| Live updates | Polling | Polling until load proves otherwise |
| Payments | A database row | Stripe, with the decision ID as idempotency key and an outbox, because a provider call cannot join a database transaction |
| Identity | Reviewer accounts: scrypt hashes from Node, sealed cookies from `iron-session` | SSO, reviewer roles, and approval limits per role |
| Rate limiting | `rate-limiter-flexible`, counted in Postgres so all instances share it | Same library on Redis, plus a firewall at the edge |
| Checks before merge | GitHub Actions: typecheck, tests on real Postgres, build | Add agent evaluations and preview deployments |

The reviewer name on a decision comes from the session, never from the request body. The largest remaining gap is authority: every reviewer can approve any amount.
