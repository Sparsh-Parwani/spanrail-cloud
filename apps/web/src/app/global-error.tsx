"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" className="dark">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#050b0f",
          color: "#f0f5f7",
          fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
          padding: "16px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "420px",
            borderRadius: "12px",
            border: "1px solid rgba(240, 245, 247, 0.14)",
            backgroundColor: "#0c161c",
            padding: "24px",
          }}
        >
          <p style={{ margin: 0, fontSize: "12px", color: "#f87171", fontFamily: "monospace" }}>
            Spanrail Cloud · Global recovery
          </p>
          <h1 style={{ marginTop: "8px", marginBottom: "8px", fontSize: "18px" }}>
            Application error
          </h1>
          <p style={{ margin: 0, fontSize: "13px", color: "#93a6b1", lineHeight: 1.5 }}>
            An unexpected root error occurred{error.digest ? ` (digest ${error.digest})` : ""}.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: "20px",
              minHeight: "44px",
              padding: "0 16px",
              borderRadius: "6px",
              border: "none",
              backgroundColor: "#2ea8d1",
              color: "#050b0f",
              fontWeight: 600,
              fontSize: "13px",
              cursor: "pointer",
            }}
          >
            Reload workspace
          </button>
        </div>
      </body>
    </html>
  );
}