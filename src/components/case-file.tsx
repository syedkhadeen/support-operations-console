"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usd } from "@/lib/format";
import type { RequestDetail } from "@/lib/queries";
import { api } from "./api";
import { Badge } from "./console";
import { clock, day, effect, STATUS, statusLabel } from "./labels";

type Decision = NonNullable<RequestDetail["decision"]>;

export function CaseFile({ id, reviewer, onBack, onOpen, next }: {
  id: number; reviewer: string; onBack: () => void; onOpen: (id: number) => void; next?: number;
}) {
  const detail = useQuery({ queryKey: ["request", id], queryFn: () => api<RequestDetail>(`/api/requests/${id}`) });
  if (!detail.data)
    return <p className="empty center" role={detail.isError ? "alert" : undefined}>{detail.isError ? detail.error.message : "Loading request"}</p>;

  const { request, customer, decision, facts, steps, related, wouldBlock } = detail.data;
  const status = statusLabel(decision);
  return (
    <article className="case">
      <button className="back" onClick={onBack}>Back to queue</button>
      <div className="case-body">
        <header className="case-head">
          <Badge {...status} />
          <h2>{decision ? effect(decision) : "Agent is reading the request"}</h2>
          <p>{customer.name}, {customer.email}. Received {day(request.createdAt)} at {clock(request.createdAt)}.</p>
        </header>
        {detail.isError && <p className="notice bad" role="alert">This page stopped updating. Do not decide until it recovers.</p>}

        <div className="compare">
          <section>
            <h3>Customer says</h3>
            <blockquote>{request.message}</blockquote>
          </section>
          <section>
            <h3>Our records show</h3>
            {facts ? <Records facts={facts} decision={decision!} related={related} onOpen={onOpen} />
              : <p className="muted">{decision ? "No order on this customer's account is linked to this request." : "Waiting for the agent to look up the order."}</p>}
          </section>
        </div>

        {decision && (
          <div className="why">
            {decision.policyReasons.length > 0 && (
              <section>
                <h3>{decision.status === "refused" ? "Why it was refused" : "Why it needs a person"}</h3>
                <ul>{decision.policyReasons.map((r) => <li key={r}>{r}</li>)}</ul>
              </section>
            )}
            <section>
              <h3>Agent's reasoning</h3>
              <p>{decision.agentReason}</p>
            </section>
          </div>
        )}
        <Steps steps={steps} />
      </div>
      {decision && <DecisionBar decision={decision} wouldBlock={wouldBlock?.message} stale={detail.isError} reviewer={reviewer} next={next} onOpen={onOpen} />}
    </article>
  );
}

/** Facts from the database. "flag" marks what should slow the reviewer down. */
function Records({ facts, decision, related, onOpen }: {
  facts: NonNullable<RequestDetail["facts"]>; decision: Decision; related: RequestDetail["related"]; onOpen: (id: number) => void;
}) {
  const { order, refund, replacement } = facts;
  const asked = decision.action === "refund" ? decision.amountCents : null;
  const claimsMoney = decision.action === "refund" || decision.action === "replacement";
  const lines: { label: string; value: React.ReactNode; flag?: boolean }[] = [
    { label: `Order ${order.id}`, value: order.items.map((i) => `${i.qty} × ${i.name}`).join(", ") },
    { label: "Paid", value: usd(order.paidCents) },
    ...(asked !== null ? [{ label: "Asked for", value: `${usd(asked)}${asked === order.paidCents ? ", the full amount" : ""}`, flag: asked > order.paidCents }] : []),
    { label: "Shipped", value: order.shippedAt ? day(order.shippedAt) : "Not shipped", flag: decision.action === "cancel" && !!order.shippedAt },
    ...(order.shippedAt ? [{
      label: "Carrier",
      value: order.carrierStatus === "lost" ? "Reported lost" : order.deliveredAt ? `Delivered ${day(order.deliveredAt)}` : "In transit",
      flag: decision.action === "refund" && order.carrierStatus !== "lost" && !order.returnReceivedAt,
    }] : []),
    ...(order.shippedAt ? [{ label: "Return", value: order.returnReceivedAt ? `Received ${day(order.returnReceivedAt)}` : "None received" }] : []),
    { label: "Refunds", value: refund ? `${usd(refund.amountCents)} by ${refund.executedBy}, ${day(refund.createdAt)}` : "None", flag: !!refund && refund.decisionId !== decision.id },
    ...(replacement ? [{ label: "Replacement", value: `Sent by ${replacement.executedBy}`, flag: replacement.decisionId !== decision.id }] : []),
    ...(order.status === "cancelled" ? [{ label: "Status", value: "Cancelled" }] : []),
  ];
  return (
    <>
      <dl>{lines.map((l) => (
        <div key={l.label} className={l.flag ? "flag" : undefined}><dt>{l.label}</dt><dd>{l.value}{l.flag && <em>Check this</em>}</dd></div>
      ))}</dl>
      {related.length > 0 && (
        <div className="related">
          <p><strong>{related.length === 1 ? "Another request" : `${related.length} other requests`} for this order{claimsMoney ? ". Compare the stories." : "."}</strong></p>
          {related.map((r) => (
            <button key={r.requestId} className="link" onClick={() => onOpen(r.requestId)}>“{r.message}” <span>{statusLabel(r).label}</span></button>
          ))}
        </div>
      )}
    </>
  );
}

function Steps({ steps }: Pick<RequestDetail, "steps">) {
  if (!steps.length) return null;
  return (
    <section className="steps">
      <h3>What the agent did</h3>
      <ol>{steps.map((s) => <li key={s.id}>{s.did}<span>{s.result}</span></li>)}</ol>
    </section>
  );
}

function DecisionBar({ decision, wouldBlock, stale, reviewer, next, onOpen }: {
  decision: Decision; wouldBlock?: string; stale: boolean; reviewer: string; next?: number; onOpen: (id: number) => void;
}) {
  const queries = useQueryClient();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function decide(verdict: "approve" | "reject") {
    setBusy(true);
    setProblem(undefined);
    try {
      await api(`/api/decisions/${decision.id}/review`, { verdict, note, shownAs: reviewer });
    } catch (error) {
      setProblem((error as Error).message);
    }
    // Always reload before unlocking. The server's record is shown, never a guess.
    await queries.invalidateQueries();
    setBusy(false);
  }

  if (decision.status !== "pending") {
    const { tone } = STATUS[decision.status];
    const who = decision.decidedBy === "agent" ? "the agent" : decision.decidedBy;
    const text = {
      executed: `Done automatically by ${who}.`, approved: decision.action === "none" ? `Marked as handled by ${who}.` : `Approved by ${who}.`, rejected: `Rejected by ${who}. Nothing was executed.`,
      refused: "Refused by store rules. Nobody can approve it.", blocked: `${who} approved this, but it was not executed. ${decision.blockedReason}`,
    }[decision.status];
    return (
      <footer className={`decide done ${tone}`} role="status">
        <div>
          {problem && <p><strong>{problem}</strong></p>}
          <p>{text}{decision.decidedAt && ` ${day(decision.decidedAt)} at ${clock(decision.decidedAt)}.`}</p>
          {decision.note && <p className="muted">Note: {decision.note}</p>}
        </div>
        {next && <button onClick={() => onOpen(next)}>Next to review</button>}
      </footer>
    );
  }
  const handOff = decision.action === "none";
  return (
    <footer className="decide">
      {wouldBlock && <p className="notice bad" role="alert">This can no longer be approved. {wouldBlock}</p>}
      {problem && <p className="notice bad" role="alert">{problem}</p>}
      <label className="note"><span>Note (optional)</span><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="actions">
        {!handOff && <button disabled={busy || stale} onClick={() => decide("reject")}>Reject</button>}
        <button className="primary" disabled={busy || stale || !!wouldBlock} onClick={() => decide("approve")}>
          {busy ? "Saving" : handOff ? "Mark as handled" : effect(decision)}
        </button>
      </div>
    </footer>
  );
}
