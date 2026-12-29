"use client";

import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CustomerOption, QueueRow } from "@/lib/queries";
import { api } from "./api";
import { CaseFile } from "./case-file";
import { age, effect, statusLabel, type Status } from "./labels";

const FILTERS: { label: string; statuses: Status[] | null }[] = [
  { label: "Needs review", statuses: ["pending", "processing"] },
  { label: "Done by agent", statuses: ["executed"] },
  { label: "Refused", statuses: ["refused", "blocked"] },
  { label: "All", statuses: null },
];
const statusOf = (row: QueueRow): Status => row.decision?.status ?? "processing";

type Props = { reviewer: string; customers: CustomerOption[] };

export function Console(props: Props) {
  // networkMode "always": the default pauses silently when the device is offline, and old data would look current.
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { refetchInterval: 2000, refetchIntervalInBackground: false, networkMode: "always", retry: 1 } } }));
  return <QueryClientProvider client={client}><Desk {...props} /></QueryClientProvider>;
}

function Desk({ reviewer, customers }: Props) {
  const queue = useQuery({ queryKey: ["requests"], queryFn: () => api<QueueRow[]>("/api/requests") });
  const [filter, setFilter] = useState(FILTERS[0]);
  const [selected, setSelected] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setSelected(Number(new URLSearchParams(location.search).get("request")) || null);
  }, []);
  const open = (id: number | null) => {
    setSelected(id);
    history.replaceState(null, "", id ? `?request=${id}` : location.pathname);
  };

  const rows = queue.data ?? [];
  const inFilter = (f: (typeof FILTERS)[number]) => rows.filter((r) => !f.statuses || f.statuses.includes(statusOf(r)));
  const visible = inFilter(filter);
  const next = rows.findLast((r) => statusOf(r) === "pending" && r.id !== selected)?.id;

  return (
    <div className="desk" data-open={selected !== null}>
      <header className="top">
        <h1>Support desk</h1>
        <p className="reviewer">Signed in as <strong>{reviewer}</strong></p>
        <button onClick={() => fetch("/api/session", { method: "DELETE" }).then(() => location.reload(), () => alert("Not signed out: no connection to the server. Try again."))}>Sign out</button>
        <button onClick={() => dialog.current?.showModal()}>New request</button>
      </header>

      <nav className="queue" aria-label="Requests">
        <div className="filters" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.label} aria-pressed={f === filter} onClick={() => setFilter(f)}>
              {f.label} <span>{queue.data ? inFilter(f).length : ""}</span>
            </button>
          ))}
        </div>
        {queue.isError && <p className="notice bad" role="alert">Queue is not updating. {queue.error.message}</p>}
        {queue.isPending && <p className="empty">Loading requests</p>}
        {queue.data && !visible.length && <p className="empty">{filter === FILTERS[0] ? "Nothing needs review." : "No requests here."}</p>}
        <ul>{visible.map((row) => <li key={row.id}><Row row={row} current={row.id === selected} onOpen={() => open(row.id)} /></li>)}</ul>
      </nav>

      <main>
        {selected
          ? <CaseFile key={selected} id={selected} reviewer={reviewer} onBack={() => open(null)} onOpen={open} next={next} />
          : <p className="empty center">Choose a request to see what the agent decided and why.</p>}
      </main>
      <NewRequest dialog={dialog} customers={customers} onCreated={(id) => { setFilter(FILTERS[0]); open(id); }} />
    </div>
  );
}

function Row({ row, current, onOpen }: { row: QueueRow; current: boolean; onOpen: () => void }) {
  const status = statusLabel(row.decision);
  const d = row.decision;
  return (
    <button className="row" aria-current={current || undefined} onClick={onOpen}>
      <span className="row-head"><strong>{d ? effect(d) : "Reading the request"}</strong><time>{age(row.createdAt)}</time></span>
      <span className="row-who">{row.customer}: “{row.message}”</span>
      <span className="row-foot"><Badge {...status} />{d?.policyReasons[0] && <span>{d.policyReasons[0]}</span>}</span>
    </button>
  );
}

export function Badge({ label, tone }: { label: string; tone: string }) {
  return <span className={`badge ${tone}`}>{label}</span>;
}

function NewRequest({ dialog, customers, onCreated }: {
  dialog: React.RefObject<HTMLDialogElement | null>; customers: CustomerOption[]; onCreated: (id: number) => void;
}) {
  const queries = useQueryClient();
  const [customerId, setCustomerId] = useState(customers[0]?.id);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const orders = customers.find((c) => c.id === customerId)?.orders ?? [];

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setState({ busy: true });
    try {
      const { id } = await api<{ id: number }>("/api/requests", { customerId, message: new FormData(form).get("message") });
      await queries.invalidateQueries({ queryKey: ["requests"] });
      form.reset();
      dialog.current?.close();
      onCreated(id);
      setState({ busy: false });
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
    }
  }
  return (
    <dialog ref={dialog} aria-labelledby="new-title">
      <form onSubmit={submit}>
        <h2 id="new-title">Test a customer request</h2>
        <p className="hint">Write as this customer. The agent handles it like a real message. Nothing is sent to anyone.</p>
        <label>Customer
          <select value={customerId} onChange={(e) => setCustomerId(Number(e.target.value))}>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <p className="hint">Their orders: {orders.join(", ")}</p>
        <label>Message
          <textarea name="message" rows={4} required maxLength={2000} placeholder={`I want a refund for order ${orders[0] ?? ""}.`} />
        </label>
        {state.error && <p className="notice bad" role="alert">{state.error}</p>}
        <div className="actions">
          <button type="button" onClick={() => dialog.current?.close()}>Close</button>
          <button className="primary" disabled={state.busy}>{state.busy ? "Sending" : "Send request"}</button>
        </div>
      </form>
    </dialog>
  );
}
