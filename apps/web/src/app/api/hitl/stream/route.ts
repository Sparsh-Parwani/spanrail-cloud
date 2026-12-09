import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertCapability, AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { getHitlCheckpointsDelta, listHitlCheckpoints } from "@/dal/hitl";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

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
    if (!ctx) {
      return NextResponse.json({ error: "Workspace context required." }, { status: 401 });
    }
    assertCapability(ctx, "hitl:read");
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

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const safeClose = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Ignore double-close
        }
      };

      abortSignal.addEventListener("abort", safeClose, { once: true });

      safeEnqueue("retry: 1000\n\n");

      let maxSeq = initialCursor.seq;
      let maxUpdatedAtMs = initialCursor.updatedAtMs;
      const startedMs = Date.now();
      let lastKeepaliveMs = startedMs;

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
          await new Promise((resolve) => setTimeout(resolve, 750));
          if (closed || abortSignal.aborted) break;

          const deltas = await getHitlCheckpointsDelta(activeCtx, maxSeq, maxUpdatedAtMs);
          if (deltas.length > 0) {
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