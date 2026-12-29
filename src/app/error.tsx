"use client";

export default function PageError({ reset }: { reset: () => void }) {
  return (
    <main className="login">
      <div>
        <h1>Support desk is not available</h1>
        <p className="muted">The page could not load. Nothing was changed.</p>
        <button className="primary" onClick={() => { reset(); location.reload(); }}>Try again</button>
      </div>
    </main>
  );
}
