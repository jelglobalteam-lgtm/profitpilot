"use server";

import { isInvoiceInScope } from "@/lib/cs-invoices";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { parseWhatsAppExport, parseMiaInvoiceNotes, whatsAppSenders, linkMiaReplies } from "@/lib/cs-whatsapp";
import { CsInvoice } from "@/models/CsInvoice";
import { CsMiaInvoiceNote } from "@/models/CsMiaInvoiceNote";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsCase } from "@/models/CsCase";
import { CsTemplate } from "@/models/CsTemplate";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { CsEvent } from "@/models/CsEvent";
import { CS_QUICK_ACTIONS, type CsStoreKey } from "@/lib/cs-types";
import { approvalCheck } from "@/lib/cs-compensation";
import { templateCountField, type TemplateCountField } from "@/lib/cs-template-count";

type Result = { ok?: boolean; error?: string };

async function editor() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (roleRank(user.role) < roleRank("editor")) return { user: null as never, error: "Sem permissão." };
  return { user, error: null };
}

const oid = (s: string) => mongoose.isValidObjectId(s);

const decideSchema = z.object({
  caseId: z.string().min(1),
  decision: z.enum(["aprovado", "aprovado_com_edicao", "rejeitado", "escalado", "nao_responder"]),
  note: z.string().max(4000).default(""),
  editedReply: z.string().max(10000).optional(),
  /** O Emanuel confirmou no aviso a compensação proposta no caso. */
  confirmCompensation: z.boolean().optional(),
  /** Marca "negociada pelo Emanuel": obrigatória para compensações fora do funil ou com base negociada. */
  negotiatedCompensation: z.boolean().optional(),
});

/**
 * Regista a decisão do Emanuel. Não envia nada: o Claude lê as decisões
 * (cs_cases) e responde no email. Uma compensação (reembolso parcial, crédito ou
 * cancelamento) só fica executável depois da confirmação explícita aqui.
 */
export async function decideCsCaseAction(
  input: z.input<typeof decideSchema>,
): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = decideSchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };

  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOne({ _id: p.data.caseId, workspaceId: wid });
  if (!c) return { error: "Caso não encontrado." };

  const { decision, note, editedReply, confirmCompensation, negotiatedCompensation } = p.data;
  const approving = decision === "aprovado" || decision === "aprovado_com_edicao";
  const comp = c.compensation;
  // Já aprovado e ainda por enviar: aprovar outra vez não muda nada, só confunde. A rotina limpa a decisão quando escreve nova proposta.
  if (approving && c.status === "para_aprovar" && (c.decision === "aprovado" || c.decision === "aprovado_com_edicao")) {
    return { error: "Este caso já está aprovado e a aguardar envio pela rotina. Não é preciso aprovar outra vez." };
  }
  let check: ReturnType<typeof approvalCheck> | null = null;
  if (approving && comp?.status === "proposta") {
    check = approvalCheck({
      comp: { kind: comp.kind, percent: comp.percent, amount: comp.amount, baseAmount: comp.baseAmount ?? null },
      store: c.store as CsStoreKey,
      confirmed: confirmCompensation === true,
      negotiated: negotiatedCompensation === true,
      role: user.role,
    });
    if (check.error !== null) return { error: check.error };
  }
  const set: Record<string, unknown> = {
    decision,
    managerNote: note,
    decidedAt: new Date(),
    decidedBy: new mongoose.Types.ObjectId(user.id),
  };
  if (decision === "aprovado_com_edicao" && editedReply) set.proposedReply = editedReply;
  // Só a confirmação na app torna a compensação executável pela rotina; rejeitar ou escalar não a confirma.
  const negotiatedEntry =
    check && check.error === null && check.negotiated && comp
      ? `Compensação negociada pelo Emanuel, fora do funil: ${comp.percent}%${
          comp.baseAmount ? ` de ${comp.baseAmount.toFixed(2)} pagos${comp.baseNote ? ` por ${comp.baseNote}` : " pelos artigos em causa"}` : ""
        } = ${comp.amount.toFixed(2)}. Marca dada na app.`
      : null;
  if (check && check.error === null) {
    set["compensation.status"] = "confirmada";
    set["compensation.confirmedAt"] = new Date();
    set["compensation.confirmedBy"] = new mongoose.Types.ObjectId(user.id);
    // Grava o nome certo do tipo ("reembolso" passa a reembolso_parcial).
    set["compensation.kind"] = check.kind;
    if (check.negotiated) {
      set["compensation.negotiatedAt"] = new Date();
      set["compensation.negotiatedBy"] = new mongoose.Types.ObjectId(user.id);
    }
  }
  if (decision === "escalado") set.status = "escalar";
  else if (decision === "rejeitado") set.status = "para_aprovar";
  else if (decision === "nao_responder") {
    // Nada se envia: a rotina da caixa arruma o email (Respondidos) e grava emailFiledAt.
    set.status = "resolvido";
    set.emailFiledAt = null;
  } else set.status = c.status === "reembolso" ? "reembolso" : "para_aprovar";
  // updateOne evita a validação do documento inteiro (dados antigos) a bloquear a decisão.
  const push = negotiatedEntry
    ? { $push: { timeline: { at: new Date(), n: ((c.timeline as unknown[] | undefined)?.length ?? 0) + 1, summary: negotiatedEntry } } }
    : {};
  await CsCase.updateOne({ _id: c._id, workspaceId: wid }, { $set: set, ...push });

  // Contadores do template: só aprovações contam. "Sem edição" só quando a proposta não foi rejeitada
  // pelo Emanuel nem revista pelo Chefe desde o último envio (decisão de 19/12/2026); senão conta como editada.
  if (c.templateId && oid(c.templateId)) {
    let field: TemplateCountField | null = null;
    if (decision === "aprovado") {
      const rejections = await CsEvent.find({ workspaceId: wid, caseId: c._id, type: "decisao:rejeitado" }, { createdAt: 1 }).lean();
      field = templateCountField({
        decision,
        timeline: c.timeline as { at?: Date; role?: string; summary?: string }[] | undefined,
        sendState: c.sendState,
        rejectedAt: rejections.map((r) => r.createdAt as Date),
      });
    } else if (decision === "aprovado_com_edicao") field = "approvedEdited";
    if (field) {
      await CsTemplate.updateOne({ _id: c.templateId, workspaceId: wid }, { $inc: { [field]: 1 } });
      // Guarda o contador usado, para a reversão descontar no mesmo.
      await CsCase.updateOne({ _id: c._id, workspaceId: wid }, { $set: { templateCountedAs: field } });
    }
  }

  // Fica registado quando o Emanuel confirma uma compensação negociada fora do funil.
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: `decisao:${decision}`,
    note: negotiatedEntry ? `${note}${note ? " " : ""}[${negotiatedEntry}]` : note,
    actorId: new mongoose.Types.ObjectId(user.id),
  });
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const revertSchema = z.object({ caseId: z.string().min(1) });

/**
 * Desfaz a última decisão do Emanuel enquanto a rotina ainda não a cumpriu: uma aprovação ainda por enviar
 * ou um "não responder". O caso volta a Para aprovar com a mesma proposta.
 */
export async function revertCsDecisionAction(input: z.infer<typeof revertSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = revertSchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };

  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOne({ _id: p.data.caseId, workspaceId: wid });
  if (!c) return { error: "Caso não encontrado." };

  const approved = c.decision === "aprovado" || c.decision === "aprovado_com_edicao";
  const notSentYet = c.status === "para_aprovar" || c.status === "reembolso";
  if (approved && !notSentYet) return { error: "A resposta já foi enviada; já não é possível reverter a aprovação." };
  if (!approved && c.decision !== "nao_responder") return { error: "Não há decisão para reverter." };
  if (c.sendState?.stage === "a_enviar") return { error: "A resposta está a ser enviada neste momento; já não é possível reverter." };
  const comp = c.compensation;
  if (comp && (comp.status === "em_execucao" || comp.status === "executada")) {
    return { error: "A compensação já está a ser executada ou foi executada; já não é possível reverter aqui." };
  }

  const set: Record<string, unknown> = { decision: null, decidedAt: null, decidedBy: null, managerNote: "", templateCountedAs: "" };
  if (c.decision === "nao_responder") {
    set.status = "para_aprovar";
    set.emailFiledAt = null;
  }
  // Uma compensação confirmada com a aprovação volta a ficar só proposta.
  if (comp?.status === "confirmada") {
    set["compensation.status"] = "proposta";
    set["compensation.confirmedAt"] = null;
    set["compensation.confirmedBy"] = null;
    // A marca "negociada pelo Emanuel" também se desfaz: volta a ser pedida na próxima aprovação.
    set["compensation.negotiatedAt"] = null;
    set["compensation.negotiatedBy"] = null;
  }
  const nextN = ((c.timeline as unknown[] | undefined)?.length ?? 0) + 1;
  const summary =
    c.decision === "nao_responder"
      ? "Decisão 'não responder' revertida pelo Emanuel: o caso volta a Para aprovar."
      : "Aprovação revertida pelo Emanuel antes do envio: não enviar; o caso volta a Para aprovar.";
  // O filtro repete o estado lido: se a rotina enviou ou mudou o caso entretanto, não se reverte nada.
  const r = await CsCase.updateOne(
    { _id: c._id, workspaceId: wid, decision: c.decision, status: c.status, "sendState.stage": { $ne: "a_enviar" } },
    { $set: set, $push: { timeline: { at: new Date(), n: nextN, summary } } },
  );
  if (r.modifiedCount === 0) return { error: "O caso mudou entretanto (a rotina pode já ter enviado). Atualize a página." };

  // A aprovação tinha somado um ao template; ao reverter, desconta-se.
  if (approved && c.templateId && oid(c.templateId)) {
    const counted = c.templateCountedAs;
    const field =
      counted === "approvedClean" || counted === "approvedEdited"
        ? counted
        : c.decision === "aprovado"
          ? "approvedClean"
          : "approvedEdited";
    await CsTemplate.updateOne({ _id: c.templateId, workspaceId: wid, [field]: { $gt: 0 } }, { $inc: { [field]: -1 } });
  }
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: "decisao:revertida",
    note: String(c.decision),
    actorId: new mongoose.Types.ObjectId(user.id),
  });
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const closeSchema = z.object({ caseId: z.string().min(1), addressAdjusted: z.boolean().optional() });

/** Marca como tratado um caso escalado ou de reembolso, depois de o Emanuel o resolver. */
export async function closeCsCaseAction(input: z.infer<typeof closeSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = closeSchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const prev = await CsCase.findOne({ _id: p.data.caseId, workspaceId: wid }, { timeline: 1 }).lean();
  const nextN = ((prev?.timeline as unknown[] | undefined)?.length ?? 0) + 1;
  const c = await CsCase.findOneAndUpdate(
    { _id: p.data.caseId, workspaceId: wid },
    p.data.addressAdjusted
      ? {
          $set: { status: "resolvido", addressAdjusted: { done: true, at: new Date(), orderName: "", address: "" } },
          $push: { timeline: { at: new Date(), n: nextN, summary: "Morada ajustada na PrimeFlow (confirmado pelo Emanuel)" } },
        }
      : { $set: { status: "resolvido" } },
  );
  if (!c) return { error: "Caso não encontrado." };
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: "concluido",
    note: p.data.addressAdjusted ? "Morada ajustada na PrimeFlow" : "",
    actorId: new mongoose.Types.ObjectId(user.id),
  });
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const noteSchema = z.object({ caseId: z.string().min(1), note: z.string().max(4000) });

export async function saveCsNoteAction(input: z.infer<typeof noteSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = noteSchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };
  await connectToDatabase();
  await CsCase.updateOne(
    { _id: p.data.caseId, workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
    { $set: { managerNote: p.data.note } },
  );
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const toggleSchema = z.object({ templateId: z.string().min(1), autoSend: z.boolean() });

export async function setCsTemplateAutoAction(
  input: z.infer<typeof toggleSchema>,
): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = toggleSchema.safeParse(input);
  if (!p.success || !oid(p.data.templateId)) return { error: "Dados inválidos." };
  await connectToDatabase();
  const t = await CsTemplate.findOne({
    _id: p.data.templateId,
    workspaceId: new mongoose.Types.ObjectId(user.workspaceId),
  });
  if (!t) return { error: "Template não encontrado." };
  if (t.alwaysManual && p.data.autoSend) {
    return { error: "Reembolsos e casos vermelhos ficam sempre com aprovação obrigatória." };
  }
  t.autoSend = p.data.autoSend;
  await t.save();
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const tplSchema = z.object({
  templateId: z.string().min(1),
  label: z.string().min(1).max(200),
  body: z.string().max(10000),
});

export async function saveCsTemplateAction(input: z.infer<typeof tplSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = tplSchema.safeParse(input);
  if (!p.success || !oid(p.data.templateId)) return { error: "Dados inválidos." };
  await connectToDatabase();
  await CsTemplate.updateOne(
    { _id: p.data.templateId, workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
    { $set: { label: p.data.label, body: p.data.body } },
  );
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const miaSchema = z.object({
  direction: z.enum(["pergunta", "pedido"]),
  textPt: z.string().max(8000).default(""),
  reply: z.string().max(8000).default(""),
  caseId: z.string().optional(),
});

export async function addCsMiaMessageAction(input: z.input<typeof miaSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = miaSchema.safeParse(input);
  if (!p.success) return { error: "Dados inválidos." };
  if (p.data.direction === "pergunta" && !p.data.textPt.trim()) return { error: "Escreva a pergunta." };
  if (p.data.direction === "pedido" && !p.data.reply.trim()) return { error: "Cole a resposta da Mia." };
  await connectToDatabase();
  await CsMiaMessage.create({
    workspaceId: new mongoose.Types.ObjectId(user.workspaceId),
    direction: p.data.direction,
    status: p.data.direction === "pergunta" ? "rascunho" : "respondida",
    textPt: p.data.textPt,
    reply: p.data.reply,
    caseId: p.data.caseId && oid(p.data.caseId) ? p.data.caseId : null,
  });
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const miaStatusSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["rascunho", "enviada", "respondida"]),
});

export async function setCsMiaStatusAction(
  input: z.infer<typeof miaStatusSchema>,
): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = miaStatusSchema.safeParse(input);
  if (!p.success || !oid(p.data.id)) return { error: "Dados inválidos." };
  await connectToDatabase();
  await CsMiaMessage.updateOne(
    { _id: p.data.id, workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
    { $set: { status: p.data.status } },
  );
  // Ao enviar à Mia, o caso passa a aguardar o fornecedor.
  if (p.data.status === "enviada") {
    const msg = await CsMiaMessage.findById(p.data.id).select("caseId").lean();
    if (msg?.caseId) {
      const c = await CsCase.findOne({ _id: msg.caseId, workspaceId: new mongoose.Types.ObjectId(user.workspaceId) }).select("timeline").lean();
      if (c) {
        await CsCase.updateOne(
          { _id: msg.caseId },
          { $set: { status: "a_aguardar_fornecedor" }, $push: { timeline: { at: new Date(), n: ((c.timeline ?? []).length as number) + 1, summary: "Pedido enviado à Mia. A aguardar resposta." } } },
        );
      }
    }
  }
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

const quickSchema = z.object({
  caseId: z.string().min(1),
  action: z.enum(CS_QUICK_ACTIONS.map((a) => a.key) as [string, ...string[]]),
});

/** Regista uma ação já feita no caso (no email ou na Shopify): entra na cronologia e atualiza o estado. */
export async function quickCsActionAction(input: z.infer<typeof quickSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = quickSchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };
  const def = CS_QUICK_ACTIONS.find((a) => a.key === p.data.action);
  if (!def) return { error: "Ação desconhecida." };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOne({ _id: p.data.caseId, workspaceId: wid });
  if (!c) return { error: "Caso não encontrado." };
  c.timeline.push({ n: c.timeline.length + 1, at: new Date(), summary: def.label });
  c.status = def.status;
  await c.save();
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: `acao:${def.key}`,
    note: def.label,
    actorId: new mongoose.Types.ObjectId(user.id),
  });
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

/** Importa a conversa da Mia (ficheiro .txt exportado do WhatsApp): grava as mensagens novas da Mia e atualiza até onde está lida. */
export async function importMiaChatAction(input: { text: string; miaName: string }): Promise<Result & { senders?: string[]; imported?: number; saved?: number; linked?: number; markedSent?: number; until?: string; missingInvoices?: string[] }> {
  const { user, error } = await editor();
  if (error) return { error };
  if (typeof input.text !== "string" || input.text.length === 0 || input.text.length > 5_000_000) return { error: "Ficheiro inválido." };
  const messages = parseWhatsAppExport(input.text);
  if (messages.length === 0) return { error: "Não encontrei mensagens. Exporte a conversa em .txt, sem multimédia." };
  const name = (input.miaName ?? "").trim().toLowerCase();
  if (!name) return { senders: whatsAppSenders(messages) };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).lean<{ coveredUntil: Date | null } | null>();
  const since = cov?.coveredUntil ? cov.coveredUntil.getTime() : 0;
  const fresh = messages.filter((m) => m.at.getTime() > since);
  const fromMia = fresh.filter((m) => m.sender.toLowerCase() === name);
  // Guarda a conversa toda, as mensagens da Mia e as do Emanuel, para dar contexto à rotina (sem duplicar se for importada outra vez).
  const chatOps = messages.map((m) => {
    const from: "mia" | "emanuel" = m.sender.toLowerCase() === name ? "mia" : "emanuel";
    const text = m.text.trim().slice(0, 4000);
    const key = `${m.at.getTime()}|${from}|${text.length}|${text.slice(0, 60)}`;
    return { updateOne: { filter: { workspaceId: wid, key }, update: { $setOnInsert: { workspaceId: wid, at: m.at, from, text, key } }, upsert: true } };
  });
  let saved = 0;
  for (let i = 0; i < chatOps.length; i += 500) {
    const r = await CsMiaChat.bulkWrite(chatOps.slice(i, i + 500), { ordered: false });
    saved += r.upsertedCount;
  }
  if (fromMia.length) {
    await CsMiaMessage.insertMany(
      fromMia.map((m) => ({ workspaceId: wid, direction: "pedido", status: "respondida", reply: m.text, reviewed: false, createdAt: m.at })),
    );
  }
  // As mensagens do próprio Emanuel na conversa: um rascunho cuja encomenda ele já citou depois de o criar passa a enviado.
  const fromMe = messages.filter((m) => m.sender.toLowerCase() !== name);
  let markedSent = 0;
  if (fromMe.length) {
    const drafts = await CsMiaMessage.find({ workspaceId: wid, direction: "pergunta", status: "rascunho", deletedAt: null })
      .select("textEn textPt createdAt caseId")
      .lean();
    const sent = linkMiaReplies(
      fromMe.map((m) => ({ text: m.text, at: m.at })),
      drafts.map((d) => ({ id: String(d._id), text: `${d.textEn ?? ""} ${d.textPt ?? ""}`, sentAt: d.createdAt as Date })),
    );
    for (const l of sent) {
      await CsMiaMessage.updateOne(
        { _id: l.questionId, workspaceId: wid },
        { $set: { status: "enviada", updatedAt: l.at }, $inc: { sentCount: 1 } },
        { timestamps: false },
      );
      const d = drafts.find((x) => String(x._id) === l.questionId);
      if (d?.caseId) {
        const c = await CsCase.findOne({ _id: d.caseId, workspaceId: wid }).select("timeline").lean();
        if (c) {
          await CsCase.updateOne(
            { _id: d.caseId },
            { $set: { status: "a_aguardar_fornecedor" }, $push: { timeline: { at: l.at, n: ((c.timeline ?? []).length as number) + 1, summary: "Pedido enviado à Mia (detetado na conversa importada). A aguardar resposta." } } },
          );
        }
      }
    }
    markedSent = sent.length;
  }
  // Liga as respostas que citam o número da encomenda aos pedidos já enviados e sem resposta.
  // Sem ler o conteúdo: fica replyReviewed false e a rotina decide se responde mesmo ou se é só "vamos verificar".
  let linked = 0;
  if (fromMia.length) {
    // Inclui os rascunhos ainda não enviados: se a Mia já respondeu sobre a encomenda depois de o rascunho ser criado, o pedido fica respondido e sai da mensagem junta.
    const open = await CsMiaMessage.find({ workspaceId: wid, direction: "pergunta", status: { $in: ["enviada", "rascunho"] }, deletedAt: null })
      .select("textEn textPt updatedAt createdAt status")
      .lean();
    const links = linkMiaReplies(
      fromMia.map((m) => ({ text: m.text, at: m.at })),
      open.map((o) => ({ id: String(o._id), text: `${o.textEn ?? ""} ${o.textPt ?? ""}`, sentAt: (o.status === "rascunho" ? o.createdAt : o.updatedAt) as Date })),
    );
    for (const l of links) {
      await CsMiaMessage.updateOne(
        { _id: l.questionId, workspaceId: wid },
        { $set: { status: "respondida", replyReviewed: false, reply: `${l.at.toISOString().slice(0, 16).replace("T", " ")}: ${l.reply}`.slice(0, 2000) } },
      );
    }
    linked = links.length;
  }
  const last = messages.reduce((a, m) => (m.at > a ? m.at : a), messages[0].at);
  await CsMiaCoverage.updateOne(
    { workspaceId: wid },
    { $set: { coveredUntil: last }, $setOnInsert: { coveredFrom: messages[0].at } },
    { upsert: true },
  );
  // Faturas anunciadas pela Mia na conversa: atualiza o saldo das já registadas e lista as que faltam importar.
  const notes = parseMiaInvoiceNotes(messages, input.miaName);
  const missing: string[] = [];
  for (const n of notes) {
    if (!isInvoiceInScope(n.number)) continue;
    await CsMiaInvoiceNote.updateOne(
      { workspaceId: wid, number: n.number },
      { $set: { amount: n.amount, balance: n.balance, announcedAt: n.at } },
      { upsert: true },
    );
    const found = await CsInvoice.findOne({ workspaceId: wid, kind: "mia_imposto", number: new RegExp(`^${n.number}`, "i"), deletedAt: null }).select("_id").lean();
    if (!found) {
      missing.push(n.number);
      continue;
    }
    if (n.balance != null) await CsInvoice.updateOne({ _id: found._id }, { $set: { miaBalance: n.balance } });
  }
  revalidatePath("/operacao/atendimento");
  return { ok: true, imported: fromMia.length, saved, linked, markedSent, until: last.toISOString(), missingInvoices: [...new Set(missing)] };
}

/** Marca como revistas as respostas da Mia importadas (depois de ver se resolvem perguntas pendentes ou trazem pedidos novos). */
export async function reviewMiaRepliesAction(): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  await connectToDatabase();
  await CsMiaMessage.updateMany(
    { workspaceId: new mongoose.Types.ObjectId(user.workspaceId), direction: "pedido", reviewed: false },
    { $set: { reviewed: true } },
  );
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

/** Marca várias perguntas como enviadas à Mia (copiadas em bloco) e põe os casos ligados a aguardar o fornecedor. */
export async function sendMiaBatchAction(input: { ids: string[] }): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const ids = (input.ids ?? []).filter(oid);
  if (ids.length === 0) return { error: "Sem perguntas." };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const msgs = await CsMiaMessage.find({ _id: { $in: ids }, workspaceId: wid }).select("caseId").lean();
  await CsMiaMessage.updateMany({ _id: { $in: msgs.map((m) => m._id) }, workspaceId: wid }, { $set: { status: "enviada" }, $inc: { sentCount: 1 } });
  for (const m of msgs) {
    if (!m.caseId) continue;
    const c = await CsCase.findOne({ _id: m.caseId, workspaceId: wid }).select("timeline").lean();
    if (c) {
      await CsCase.updateOne(
        { _id: m.caseId },
        { $set: { status: "a_aguardar_fornecedor" }, $push: { timeline: { at: new Date(), n: ((c.timeline ?? []).length as number) + 1, summary: "Pedido enviado à Mia. A aguardar resposta." } } },
      );
    }
  }
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}
