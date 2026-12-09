import { ImageResponse } from "next/og";

export const alt = "Spanrail Cloud — AI Agent Observability, HITL Governance & Evals";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "56px 64px",
          backgroundColor: "#050b0f",
          backgroundImage:
            "radial-gradient(circle at 88% 14%, rgba(46, 168, 209, 0.22), transparent 52%)",
          color: "#f0f5f7",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            <div
              style={{
                width: "44px",
                height: "44px",
                borderRadius: "10px",
                border: "2px solid #4cc0e6",
                backgroundColor: "#0c161c",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                gap: "5px",
                padding: "8px",
              }}
            >
              <div style={{ width: "16px", height: "3px", backgroundColor: "#f0f5f7", borderRadius: "2px" }} />
              <div style={{ width: "22px", height: "3px", backgroundColor: "#2ea8d1", borderRadius: "2px", alignSelf: "flex-end" }} />
              <div style={{ width: "12px", height: "3px", backgroundColor: "#f2994a", borderRadius: "2px" }} />
            </div>
            <span style={{ fontSize: "26px", fontWeight: 700, letterSpacing: "-0.02em" }}>
              Spanrail Cloud
            </span>
          </div>

          <div
            style={{
              display: "flex",
              padding: "8px 16px",
              borderRadius: "8px",
              border: "1px solid rgba(76, 192, 230, 0.35)",
              backgroundColor: "#0c2430",
              color: "#4cc0e6",
              fontSize: "18px",
              fontFamily: "monospace",
            }}
          >
            @spanrail/sdk
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "960px" }}>
          <div
            style={{
              fontSize: "58px",
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
              color: "#f0f5f7",
            }}
          >
            AI agent observability, inline guardrails &amp; HITL governance.
          </div>
          <div style={{ fontSize: "24px", color: "#93a6b1", lineHeight: 1.4 }}>
            10,000-row virtualized Postgres trace ledger, real-time SSE approval queues,
            prompt-diff evals, and zero-dependency TypeScript ingestion.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(240, 245, 247, 0.12)",
            paddingTop: "24px",
          }}
        >
          <div style={{ display: "flex", gap: "16px" }}>
            <span
              style={{
                padding: "8px 14px",
                borderRadius: "6px",
                backgroundColor: "#0c161c",
                border: "1px solid rgba(240, 245, 247, 0.12)",
                color: "#34d399",
                fontSize: "16px",
                fontFamily: "monospace",
              }}
            >
              Neon Postgres + Drizzle
            </span>
            <span
              style={{
                padding: "8px 14px",
                borderRadius: "6px",
                backgroundColor: "#0c161c",
                border: "1px solid rgba(240, 245, 247, 0.12)",
                color: "#f2994a",
                fontSize: "16px",
                fontFamily: "monospace",
              }}
            >
              Stateless HITL SSE
            </span>
            <span
              style={{
                padding: "8px 14px",
                borderRadius: "6px",
                backgroundColor: "#0c161c",
                border: "1px solid rgba(240, 245, 247, 0.12)",
                color: "#4cc0e6",
                fontSize: "16px",
                fontFamily: "monospace",
              }}
            >
              Better Auth + Polar.sh
            </span>
          </div>
          <span style={{ fontSize: "16px", color: "#788d99", fontFamily: "monospace" }}>
            Built by Sparsh Parwani
          </span>
        </div>
      </div>
    ),
    { ...size }
  );
}