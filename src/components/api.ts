export async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => null);
  if (!res) throw new Error("No connection to the server. Check your network and try again.");
  if (res.status === 401 && url !== "/api/session") location.reload(); // session ended, show the sign-in page
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? "The server did not answer. Try again.");
  return data as T;
}
