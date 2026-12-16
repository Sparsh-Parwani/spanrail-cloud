import { NextResponse } from "next/server";
import { resolveWorkspaceContext } from "@/dal/context";
import { loadWorkspaceShellData } from "@/dal/shell";

export async function GET() {
  const ctx = await resolveWorkspaceContext();
  if (!ctx) return NextResponse.json({ error: "Workspace required." }, { status: 401 });
  return NextResponse.json(await loadWorkspaceShellData(ctx), { headers: { "Cache-Control": "no-store" } });
}
