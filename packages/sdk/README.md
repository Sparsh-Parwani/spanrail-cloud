# `@spanrail/sdk`

Zero-dependency TypeScript ingestion SDK for **Spanrail Cloud** — multi-tenant AI agent observability, inline guardrails, and Human-in-the-Loop governance.

- Runtime dependencies: `0` (native `fetch`, `AbortSignal.timeout`, Web Crypto `randomUUID`)
- Outputs: Dual ESM + CJS + TypeScript `.d.ts`
- Built-in batching, exponential retry backoff with jitter on `429`/`5xx`, `Idempotency-Key` headers, 16 KB span attribute capping, and a Vercel AI SDK `7+` `createAISDKObserver` adapter.

## Install

    pnpm add @spanrail/sdk

## Quickstart

    import { createSpanrail } from "@spanrail/sdk";

    const spanrail = createSpanrail({
      apiKey: process.env.SPANRAIL_API_KEY!,
      baseUrl: process.env.SPANRAIL_URL,
      service: "refund-agent",
      environment: "production",
    });

    const trace = spanrail.startTrace({
      model: "gemini-3.8-flash",
      provider: "google",
      promptVersion: "v15",
    });

    trace.span({
      name: "tool.issue_refund",
      kind: "tool",
      durationMs: 64,
      attributes: { order_id: "ORD-88412" },
    });

    trace.end({ status: "ok" });
    await spanrail.flush();

## Author

Sparsh Parwani (`https://github.com/Sparsh-Parwani`) · MIT License