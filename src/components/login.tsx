"use client";

import { useState, type FormEvent } from "react";
import { api } from "./api";

export function Login() {
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setState({ busy: true });
    try {
      await api("/api/session", { username: form.get("username"), password: form.get("password") });
      location.reload();
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
    }
  }
  return (
    <main className="login">
      <form onSubmit={submit}>
        <h1>Support desk</h1>
        <p className="muted">Sign in to review requests. Your name is recorded on every decision.</p>
        <label>Username<input name="username" autoComplete="username" autoCapitalize="none" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        {state.error && <p className="notice bad" role="alert">{state.error}</p>}
        <button className="primary" disabled={state.busy}>{state.busy ? "Signing in" : "Sign in"}</button>
      </form>
    </main>
  );
}
