import { createPublicKey } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBackupOwner, saveRecoveryKey } from "@/lib/db-backup/service";
import { storageReady } from "@/lib/db-backup/storage";
import { authErrorResponse } from "@/lib/require-auth";

export const dynamic = "force-dynamic";

const b64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(8000);
const schema = z.object({ publicKey: b64, privateKeyBox: z.object({ iv: b64, data: b64 }) }).strict();

function isRsa4096(publicKey: string): boolean {
  try {
    const k = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    return k.asymmetricKeyType === "rsa" && k.asymmetricKeyDetails?.modulusLength === 4096;
  } catch {
    return false;
  }
}

/** Recebe a chave que fecha as cópias. O código de recuperação fica no navegador e nunca passa por aqui. */
export async function POST(request: Request) {
  try {
    await requireBackupOwner();
    if (!storageReady()) return NextResponse.json({ error: "Falta criar o armazém na Vercel." }, { status: 409 });
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success || !isRsa4096(parsed.data.publicKey)) {
      return NextResponse.json({ error: "Chave inválida. Atualize a página e tente outra vez." }, { status: 400 });
    }
    await saveRecoveryKey(parsed.data);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return authErrorResponse(e);
  }
}
