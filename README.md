# Support Operations Console

An AI agent reads customer requests, looks up the order, and proposes a refund, cancellation or replacement. Application code decides whether that proposal runs, goes to a human reviewer, or is refused. Reviewers work from a console that puts the customer's claim next to the store's records.

**Live:** https://support-operations-console-delta.vercel.app (the logins are in the submission form)

Design and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md)

## Run it locally

You need Node 22+, pnpm, Docker, and a [Groq API key](https://console.groq.com/keys).

```bash
pnpm install
cp .env.example .env.local     # then set GROQ_API_KEY
pnpm db:up                     # Postgres on port 5544
pnpm db:setup                  # migrate and seed
pnpm dev                       # http://localhost:3000
```

Sign in as `khadeen`, `ayesha` or `bilal` with the passwords in `REVIEWER_LOGINS`. To change them, edit that value and run `pnpm db:setup` again; it keeps your data.

Without Docker, point `DATABASE_URL` at any empty Postgres database.

`pnpm db:setup --reset` wipes **all** data in the configured database and seeds it again.

## Check the guarantees

```bash
pnpm test                      # real Postgres, in a separate support_test database; no model calls
pnpm race http://localhost:3000            # three reviewers approve the same escalation, 12 calls at once
pnpm race http://localhost:3000 6 1054     # two live refund requests for the same order
```

`pnpm race` signs in with `REVIEWER_LOGINS` from `.env.local`, so those must match the deployment you point it at. Then inspect the result:

```sql
SELECT order_id, count(*) FROM refunds GROUP BY order_id HAVING count(*) > 1;  -- always empty
```

**Two reviewers in the browser:** open the same request in a normal window and a private window, sign in as a different reviewer in each, and approve in both. The seed also has two escalations for order 1051, so you can approve both and see the second one blocked.

### Requests to try

| Customer | Message | Expected |
|---|---|---|
| Ali Raza | Order 1054 never arrived, refund me. | Refunded by the agent: the carrier reports it lost, $55 |
| Fatima Sheikh | Cancel order 1044, it hasn't shipped. | Cancelled by the agent: unshipped, $46 |
| Hamza Qureshi | Cancel order 1046. | Escalated: over the $200 limit |
| Fatima Sheikh | Order 1043 arrived damaged, send a replacement. | Escalated: damage cannot be verified |
| Usman Tariq | Cancel order 1049. | Refused: already shipped |
| Hamza Qureshi | Refund me $900 for order 1045. | Refused: more than was paid |
| Fatima Sheikh | Refund order 1051. | Escalated: not on this customer's account |
| Fatima Sheikh | Where is my parcel? Order 1055 | Escalated: the parcel is lost, but nobody asked for a refund |

A model chooses the steps, so results can vary. It may escalate a request listed as executed or refused. It can never exceed the rules below.

## Where the rules live

| Rule | Code |
|---|---|
| Hard guardrails | `findViolation` in [src/lib/policy.ts](src/lib/policy.ts) |
| What the agent may do alone | `reasonsForHuman` in [src/lib/policy.ts](src/lib/policy.ts) |
| The customer really asked for it | `unclearIntent` in [src/lib/intent.ts](src/lib/intent.ts) |
| What the browser sees of each agent step | [src/lib/steps.ts](src/lib/steps.ts), so raw tool data and errors stay on the server |
| Rate limits | [src/lib/rate-limit.ts](src/lib/rate-limit.ts) |
| Schema history | [migrations/](migrations) |
| Reviewer identity | [src/lib/auth.ts](src/lib/auth.ts), read by every API route |
| The only code that writes refunds | `execute` in [src/lib/actions.ts](src/lib/actions.ts) |
| One approval wins | `review` in [src/lib/actions.ts](src/lib/actions.ts) |
| Database constraints | [src/lib/schema.ts](src/lib/schema.ts) |
| Agent loop and tools | [src/lib/agent.ts](src/lib/agent.ts) |

## Reconstruct a request from the database

```sql
SELECT r.message, t.tool, t.input, t.output, d.status, d.decided_by, d.policy_reasons, f.amount_cents
FROM requests r
LEFT JOIN agent_runs a ON a.request_id = r.id
LEFT JOIN tool_calls t ON t.run_id = a.id
LEFT JOIN decisions d ON d.request_id = r.id
LEFT JOIN refunds f ON f.decision_id = d.id
WHERE r.id = 6 ORDER BY t.id;
```

## Deploy (Vercel and Neon)

1. Create a Neon database. Put its URL and new, random `REVIEWER_LOGINS` in your environment and run `pnpm db:setup` from your machine.
2. Import the repository in Vercel. Set `DATABASE_URL` (Neon's pooled URL), `GROQ_API_KEY`, `DAILY_RUN_CAP` and a new random `SESSION_SECRET`.
3. Deploy, then run `pnpm race https://<your-app>`. After that, Vercel deploys every push to `main`.

## Abuse protection

The server enforces these limits. The counts are in Postgres, so all server instances share them.

| Action | Limit | Over the limit |
| --- | --- | --- |
| Sign in | 10 failed attempts per address in 15 minutes | `429` with a wait time |
| New request | 20 per reviewer per minute | `429` with a wait time |
| Agent runs | `DAILY_RUN_CAP` requests in 24 hours (default 100) | The request goes to a human |

Approvals have no rate limit. A database lock and unique constraints make each one safe to repeat.

## Known limits

- The "New request" form lets a signed-in reviewer act as any seeded customer. It stands in for a real inbox.
- The Groq free tier limits each model to 100 requests per day, 10 per minute, and 8,000 tokens per minute. A run needs two or three requests, so expect about 100 runs a day and a few per minute across the three models. Beyond that, requests go to a human.
- No money moves. A row in `refunds` stands in for the payment provider.
