import { NextResponse } from "next/server";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { loadOlderCases } from "@/lib/cs-data";

export const dynamic = "force-dynamic";

/** Os casos resolvidos há dias, que a página do Atendimento lê depois de abrir. Só leitura. */
export async function GET() {
  try {
    const user = await requireUser();
    return NextResponse.json(await loadOlderCases(user.workspaceId), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}
