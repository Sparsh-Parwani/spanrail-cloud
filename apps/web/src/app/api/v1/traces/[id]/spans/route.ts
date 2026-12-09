import { type NextRequest, NextResponse } from "next/server";
import { AuthorizationError, resolveWorkspaceContext } from "@/dal/context";
import { getTraceWithSpans } from "@/dal/traces";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await resolveWorkspaceContext();
    if (!ctx) {
      return NextResponse.json(
        { error: "Workspace session or sandbox cookie required." },
        { status: 401 }
      );
    }

    const { id } = await context.params;
    const result = await getTraceWithSpans(ctx, id);
    if (!result) {
      return NextResponse.json({ error: "Trace not found." }, { status: 404 });
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("[api/v1/traces/[id]/spans GET] Failed:", error);
    return NextResponse.json({ error: "Failed to load span waterfall." }, { status: 500 });
  }
}