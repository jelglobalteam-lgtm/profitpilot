import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { CsCase } from "@/models/CsCase";
import { CsCaseImage } from "@/models/CsCaseImage";
import { attachmentName, attachmentRejection, attachmentsLocked } from "@/lib/cs-reply-attachments";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function loadCase(ctx: Ctx) {
  const user = await requireUser();
  if (roleRank(user.role) < roleRank("editor")) return { error: NextResponse.json({ error: "Sem permissão." }, { status: 403 }) };
  const { id } = await ctx.params;
  if (!mongoose.isValidObjectId(id)) return { error: NextResponse.json({ error: "Caso inválido." }, { status: 400 }) };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOne({ _id: id, workspaceId: wid, deletedAt: null }, { status: 1, decision: 1, decidedAt: 1, sendState: 1, attachments: 1 }).lean();
  if (!c) return { error: NextResponse.json({ error: "Caso não encontrado." }, { status: 404 }) };
  return { c, wid };
}

function caseState(c: {
  status: string;
  decision?: string | null;
  decidedAt?: Date | null;
  sendState?: { stage?: string | null; at?: Date | null } | null;
  attachments?: { size?: number | null }[] | null;
}) {
  return { status: c.status, decision: c.decision, decidedAt: c.decidedAt, sendState: c.sendState, attachments: c.attachments ?? [] };
}

/** Junta um anexo (imagem ou PDF) à resposta proposta de um caso ainda por aprovar. */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const r = await loadCase(ctx);
    if (r.error) return r.error;
    const { c, wid } = r;
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta o ficheiro." }, { status: 400 });
    const state = caseState(c);
    const why = attachmentRejection(state, { type: file.type, size: file.size, name: file.name });
    if (why) return NextResponse.json({ error: why }, { status: 400 });

    const data = Buffer.from(await file.arrayBuffer());
    const hash = createHash("sha1").update(data).digest("hex");
    const name = attachmentName(file.name, file.type);
    const img = await CsCaseImage.create({
      workspaceId: wid,
      caseId: c._id,
      name,
      contentType: file.type,
      size: data.length,
      hash,
      data,
      purpose: "resposta",
    });
    // Só junta se o caso continuar no mesmo estado e sem envio em curso (corrida com a aprovação ou o envio).
    const res = await CsCase.updateOne(
      { _id: c._id, status: c.status, decision: c.decision ?? null, "sendState.stage": { $ne: "a_enviar" } },
      { $push: { attachments: { name, imageId: img._id, contentType: file.type, size: data.length, addedAt: new Date() } } },
    );
    if (res.modifiedCount !== 1) {
      await CsCaseImage.deleteOne({ _id: img._id });
      return NextResponse.json({ error: "O caso mudou entretanto. Atualize a página." }, { status: 409 });
    }
    revalidatePath("/operacao/atendimento");
    return NextResponse.json({ ok: true, id: String(img._id), name });
  } catch (e) {
    return authErrorResponse(e);
  }
}

/** Retira um anexo da resposta (?imageId=...), enquanto a resposta estiver por aprovar. */
export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const r = await loadCase(ctx);
    if (r.error) return r.error;
    const { c } = r;
    const imageId = new URL(request.url).searchParams.get("imageId") ?? "";
    if (!mongoose.isValidObjectId(imageId)) return NextResponse.json({ error: "Anexo inválido." }, { status: 400 });
    const locked = attachmentsLocked(caseState(c));
    if (locked) return NextResponse.json({ error: locked }, { status: 400 });
    const oid = new mongoose.Types.ObjectId(imageId);
    const res = await CsCase.updateOne(
      { _id: c._id, status: c.status, decision: c.decision ?? null, "sendState.stage": { $ne: "a_enviar" } },
      { $pull: { attachments: { imageId: oid } } },
    );
    if (res.modifiedCount !== 1) return NextResponse.json({ error: "Anexo não encontrado neste caso." }, { status: 404 });
    await CsCaseImage.deleteOne({ _id: oid, caseId: c._id, purpose: "resposta" });
    revalidatePath("/operacao/atendimento");
    return NextResponse.json({ ok: true });
  } catch (e) {
    return authErrorResponse(e);
  }
}
