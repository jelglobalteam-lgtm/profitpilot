import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { CsCase } from "@/models/CsCase";
import { resolveMailbox } from "@/lib/mailbox";
import { senderOf } from "@/lib/mail/case-send-core";
import { parsePhotosLink, readEmailPhotos } from "@/lib/mail/case-photos";
import { MailError } from "@/lib/mail/imap-tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Fotografias do email em photosLink do caso, convertidas para JPEG (também HEIC),
 * para o cartão do caso as mostrar. Só leitura na caixa de email.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: "Caso inválido." }, { status: 400 });
    await connectToDatabase();
    const c = await CsCase.findOne(
      { _id: id, workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
      { store: 1, photosLink: 1 },
    ).lean();
    if (!c) return NextResponse.json({ error: "Caso não encontrado." }, { status: 404 });
    const link = parsePhotosLink((c as { photosLink?: { url?: string } }).photosLink?.url);
    if (!link) return NextResponse.json({ error: "O caso não tem ligação às fotografias." }, { status: 404 });
    const sender = senderOf(String(c.store));
    if (!sender) return NextResponse.json({ error: "Loja sem caixa de email conhecida." }, { status: 404 });
    try {
      const cred = await resolveMailbox(sender.mailbox);
      const photos = await readEmailPhotos(cred, link.folder, link.uid);
      return NextResponse.json({ photos }, { headers: { "Cache-Control": "private, max-age=600" } });
    } catch (e) {
      const msg = e instanceof MailError ? e.message : "Não foi possível ler as fotografias na caixa de email.";
      return NextResponse.json({ error: msg }, { status: 502 });
    }
  } catch (e) {
    return authErrorResponse(e);
  }
}
