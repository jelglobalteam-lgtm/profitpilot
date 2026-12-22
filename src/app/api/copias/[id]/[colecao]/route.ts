import { NextResponse } from "next/server";
import { PREFIX, isBackupId, isCollectionName } from "@/lib/db-backup/policy";
import { requireBackupOwner } from "@/lib/db-backup/service";
import { blobStorage } from "@/lib/db-backup/storage";
import { authErrorResponse } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Entrega o ficheiro de uma coleção tal como está guardado, cifrado. Só o navegador do proprietário o abre. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string; colecao: string }> }) {
  try {
    await requireBackupOwner();
    const { id, colecao } = await ctx.params;
    const file = isBackupId(id) && isCollectionName(colecao) ? await blobStorage.read(`${PREFIX}${id}/${colecao}`) : null;
    if (!file) return NextResponse.json({ error: "Esta cópia já não existe." }, { status: 404 });
    return new NextResponse(file, {
      headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return authErrorResponse(e);
  }
}
