import { mongo } from "mongoose";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { isBackupId, isCollectionName } from "@/lib/db-backup/policy";
import { RestoreError, compareRecord, missingIds, restoreMissing, restoreRecord } from "@/lib/db-backup/restore";
import { appDb, appSecret, requireBackupOwner } from "@/lib/db-backup/service";
import { blobStorage } from "@/lib/db-backup/storage";
import { authErrorResponse } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Body = { action?: unknown; backupId?: unknown; collection?: unknown; ids?: unknown; records?: unknown };

/**
 * Compara ou repõe registos que o navegador já abriu. O pedido vem em BSON, para os registos chegarem sem
 * perder os tipos. Cada registo é conferido contra a cópia antes de ser escrito.
 */
export async function POST(request: Request) {
  try {
    const user = await requireBackupOwner();
    let body: Body;
    try {
      body = mongo.BSON.deserialize(new Uint8Array(await request.arrayBuffer()), { promoteBuffers: true }) as Body;
    } catch {
      return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
    }
    const { action, backupId, collection } = body;
    if (typeof backupId !== "string" || !isBackupId(backupId) || typeof collection !== "string" || !isCollectionName(collection)) {
      return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
    }
    const db = await appDb();
    if (action === "faltam" && Array.isArray(body.ids)) {
      return NextResponse.json({ missing: await missingIds({ db, collection }, body.ids) });
    }
    const records = Array.isArray(body.records) ? body.records : [];
    if (records.length === 0 || !records.every((r) => r instanceof Uint8Array)) {
      return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
    }
    const target = { db, storage: blobStorage, secret: appSecret(), backupId, collection };
    if (action === "comparar") return NextResponse.json(await compareRecord(target, records[0]));
    if (action === "repor") {
      const r = await restoreRecord(target, records[0], user.id);
      revalidatePath("/", "layout");
      return NextResponse.json(r);
    }
    if (action === "repor-em-falta") {
      const r = await restoreMissing(target, records, user.id);
      revalidatePath("/", "layout");
      return NextResponse.json(r);
    }
    return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  } catch (e) {
    if (e instanceof RestoreError) return NextResponse.json({ error: e.message }, { status: 409 });
    return authErrorResponse(e);
  }
}
