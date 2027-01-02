import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { CsCase } from "@/models/CsCase";
import { resolveMailbox } from "@/lib/mailbox";
import { senderOf } from "@/lib/mail/case-send-core";
import type { PhotoLine } from "@/lib/email-photos-core";
import { parsePhotosLink, streamEmailPhotos } from "@/lib/mail/case-photos";
import { MailError } from "@/lib/mail/imap-tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Fotografias do email em photosLink do caso, convertidas para JPEG (também HEIC),
 * para o cartão do caso e a janela de comparar. Seguem uma por linha (JSON), assim que cada
 * uma fica pronta, para a primeira aparecer sem esperar pelas outras. Só leitura na caixa de email.
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: "Caso inválido." }, { status: 400 });
    await connectToDatabase();
    const c = await CsCase.findOne(
      { _id: id, workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
      { store: 1, photosLink: 1, customerEmail: 1 },
    ).lean();
    if (!c) return NextResponse.json({ error: "Caso não encontrado." }, { status: 404 });
    const link = parsePhotosLink((c as { photosLink?: { url?: string } }).photosLink?.url);
    if (!link) return NextResponse.json({ error: "O caso não tem ligação às fotografias." }, { status: 404 });
    const sender = senderOf(String(c.store));
    if (!sender) return NextResponse.json({ error: "Loja sem caixa de email conhecida." }, { status: 404 });
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (line: PhotoLine) => {
          // Quem pediu já fechou a página: não há a quem entregar.
          if (!request.signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        };
        try {
          const cred = await resolveMailbox(sender.mailbox);
          const { pdfs } = await streamEmailPhotos(cred, link.folder, link.uid, (photo) => send({ photo }), {
            signal: request.signal,
            from: String(c.customerEmail ?? ""),
            expected: c.photosLink?.count ?? 0,
          });
          send({ done: true, pdfs });
        } catch (e) {
          send({ error: e instanceof MailError ? e.message : "Não foi possível ler as fotografias na caixa de email." });
        }
        if (!request.signal.aborted) controller.close();
      },
    });
    return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}
