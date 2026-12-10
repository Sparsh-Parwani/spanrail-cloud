import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertCapability, AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { getHitlCheckpointsDelta, listHitlCheckpoints } from "@/dal/hitl";
import { consumeRateLimitBucket } from "@/dal/sandbox";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const MAX_CONCURRENT_STREAMS_PER_TENANT = 4;
const activeStreamsByTenant = new Map<string, number>();

function parseCursorHeader(raw: string | null): { seq: number; updatedAtMs: number } {
  if (!raw) return { seq: 0, updatedAtMs: 0 };
  const [seqPart, tsPart] = raw.split(":");
  const seq = Number.parseInt(seqPart ?? "0", 10);
  const updatedAtMs = Number.parseInt(tsPart ?? "0", 10);
  return {
    seq: Number.isFinite(seq) && seq >= 0 ? seq : 0,
    updatedAtMs: Number.isFinite(updatedAtMs) && updatedAtMs >= 0 ? updatedAtMs : 0,
  };
}

export async function GET(request: NextRequest) {
  let ctx;
  try {
    ctx = await resolveWorkspaceContext();
    if (!ctx || ctx.kind === "readonly_preview") {
      return NextResponse.json({ error: "Workspace context required." }, { status: 401 });
    }
    assertCapability(ctx, "hitl:read");

    const rl = await consumeRateLimitBucket({
      key: `hitl_sse_connect:${ctx.tenantKey}`,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "SSE reconnect rate limit exceeded.", code: "RATE_LIMITED" },
        { status: 429 }
      );
    }

    const currentOpen = activeStreamsByTenant.get(ctx.tenantKey) ?? 0;
    if (currentOpen >= MAX_CONCURRENT_STREAMS_PER_TENANT) {
      return NextResponse.json(
        { error: "Too many concurrent HITL streams for this workspace.", code: "STREAM_LIMIT" },
        { status: 429 }
      );
    }
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const lastEventId =
    request.headers.get("last-event-id") ?? request.nextUrl.searchParams.get("afterSeq");
  const initialCursor = parseCursorHeader(lastEventId);

  const encoder = new TextEncoder();
  const abortSignal = request.signal;
  const activeCtx = ctx;
  const tenantKey = activeCtx.tenantKey;

  activeStreamsByTenant.set(tenantKey, (activeStreamsByTenant.get(tenantKey) ?? 0) + 1);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let released = false;

      const releaseSlot = () => {
        if (released) return;
        released = true;
        const nextCount = (activeStreamsByTenant.get(tenantKey) ?? 1) - 1;
        if (nextCount <= 0) {
          activeStreamsByTenant.delete(tenantKey);
        } else {
          activeStreamsByTenant.set(tenantKey, nextCount);
        }
      };

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const safeClose = () => {
        releaseSlot();
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Ignore double-close
        }
      };

      abortSignal.addEventListener("abort", safeClose, { once: true });

      safeEnqueue("retry: 1500\n\n");

      let maxSeq = initialCursor.seq;
      let maxUpdatedAtMs = initialCursor.updatedAtMs;
      const startedMs = Date.now();
      let lastKeepaliveMs = startedMs;
      let idlePollMs = 1000;

      try {
        if (maxSeq === 0 && maxUpdatedAtMs === 0) {
          const initialList = await listHitlCheckpoints(activeCtx, { state: "all", limit: 50 });
          for (const item of initialList) {
            maxSeq = Math.max(maxSeq, item.seq);
            maxUpdatedAtMs = Math.max(maxUpdatedAtMs, Date.parse(item.updatedAt) || 0);
          }
          safeEnqueue(
            `id: ${maxSeq}:${maxUpdatedAtMs}\nevent: snapshot\ndata: ${JSON.stringify({
              checkpoints: initialList,
            })}\n\n`
          );
        }

        while (!closed && !abortSignal.aborted && Date.now() - startedMs < 55_000) {
          await new Promise((resolve) => setTimeout(resolve, idlePollMs));
          if (closed || abortSignal.aborted) break;

          const deltas = await getHitlCheckpointsDelta(activeCtx, maxSeq, maxUpdatedAtMs);
          if (deltas.length > 0) {
            idlePollMs = 1000;
            for (const item of deltas) {
              maxSeq = Math.max(maxSeq, item.seq);
              const ts = Date.parse(item.updatedAt) || 0;
              maxUpdatedAtMs = Math.max(maxUpdatedAtMs, ts);
              safeEnqueue(
                `id: ${maxSeq}:${maxUpdatedAtMs}\nevent: checkpoint_upsert\ndata: ${JSON.stringify(
                  item
                )}\n\n`
              );
            }
          } else {
            // Back off idle Neon polling 1s -> 2s -> 4s when queue is quiet
            idlePollMs = Math.min(4000, idlePollMs * 2);
          }

          if (Date.now() - lastKeepaliveMs >= 15_000) {
            lastKeepaliveMs = Date.now();
            safeEnqueue(`: keepalive ${Date.now()}\n\n`);
          }
        }
      } catch (err) {
        if (!abortSignal.aborted) {
          console.warn("[api/hitl/stream] Loop terminated:", err);
        }
      } finally {
        safeClose();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}