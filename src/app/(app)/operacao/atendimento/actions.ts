"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import mongoose from "mongoose";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { compensationHold } from "@/lib/compensation-hold";
import { sealCompensation, sealPromise } from "@/lib/approval-seal";
import { eur, scanReplyPromises } from "@/lib/cost-guard-core";
import { parseLocaleNumber } from "@/lib/parse-number";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { CsCase } from "@/models/CsCase";
import { CsTemplate } from "@/models/CsTemplate";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { CsEvent } from "@/models/CsEvent";
import { templateAutoState } from "@/lib/cs-auto-templates";
import { caseSnapshot, dropTrial, recordTrial } from "@/lib/cs-auto-trial";
import { CS_QUICK_ACTIONS, type CsStoreKey } from "@/lib/cs-types";
import { markCaseAskedMia } from "@/lib/cs-mia-sent";
import { approvalCheck } from "@/lib/cs-compensation";
import { ptAfterEdit, replyRecord } from "@/lib/cs-reply-edit";
import { beforeEscalation, isClosedCase, isEscalatedAt, sameOrder, stateBefore, type EscalationSource } from "@/lib/cs-escalation";
import { plainText } from "@/lib/cs-case-search";
import { templateCountField, type TemplateCountField } from "@/lib/cs-template-count";

type Result = { ok?: boolean; error?: string; /** Quando ficou gravado, pelo relógio do servidor. */ at?: string };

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
  /** Valor da compensação que ele tinha no ecrã ao aprovar. */
  compensationAmount: z.string().max(20).optional(),
  /** Tipo, percentagem e base que ele tinha no ecrã (compensationKey). */
  compensationSeen: z.string().max(80).optional(),
  /** Máximo que autoriza gastar com o que a resposta promete (0 = nada). */
  promiseMax: z.string().max(20).optional(),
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
  const caseId = new mongoose.Types.ObjectId(p.data.caseId);
  // Tudo o que se lê vai de uma vez: com a base de dados ocupada, cada leitura seguida esperava pela sua vez (30/12/2026: 7 a 15 s).
  const [c, snapshot, rejections] = await Promise.all([
    CsCase.findOne({ _id: caseId, workspaceId: wid }),
    // Para o ensaio do envio automático: o caso como estava antes desta decisão.
    caseSnapshot(caseId).catch(() => null),
    p.data.decision === "aprovado" ? CsEvent.find({ workspaceId: wid, caseId, type: "decisao:rejeitado" }, { createdAt: 1 }).lean() : [],
  ]);
  if (!c) return { error: "Caso não encontrado." };

  const { decision, note, editedReply, confirmCompensation, negotiatedCompensation, compensationAmount, compensationSeen, promiseMax } = p.data;
  const approving = decision === "aprovado" || decision === "aprovado_com_edicao";
  const comp = c.compensation;
  const wasApproved = c.decision === "aprovado" || c.decision === "aprovado_com_edicao";
  // Confirmada sem o selo da app: não se executa. Aprovar outra vez é o que a destranca.
  const held = compensationHold(String(c._id), comp) !== null;
  if (held && wasApproved && !approving) return { error: "Reverta primeiro a aprovação: a compensação deste caso está confirmada." };
  // Já aprovado e ainda por enviar: aprovar outra vez não muda nada, só confunde. A rotina limpa a decisão quando escreve nova proposta.
  if (approving && (c.status === "para_aprovar" || c.status === "reembolso") && wasApproved && !held) {
    return { error: "Este caso já está aprovado e a aguardar envio pela rotina. Não é preciso aprovar outra vez." };
  }
  let check: ReturnType<typeof approvalCheck> | null = null;
  if (approving && comp && (comp.status === "proposta" || held)) {
    check = approvalCheck({
      comp: { kind: comp.kind, percent: comp.percent, amount: comp.amount, baseAmount: comp.baseAmount ?? null },
      store: c.store as CsStoreKey,
      confirmed: confirmCompensation === true,
      negotiated: negotiatedCompensation === true,
      role: user.role,
      seenAmount: compensationAmount ?? "",
      seenKey: compensationSeen ?? "",
    });
    if (check.error !== null) return { error: check.error };
  }
  // Uma resposta que promete um reenvio, um gasto nosso ou um reembolso só se aprova com o máximo que ele autoriza.
  const now = new Date();
  const reply = decision === "aprovado_com_edicao" && editedReply ? editedReply : (c.proposedReply ?? "");
  const promises = approving ? scanReplyPromises(reply, check ? "confirmada" : (comp?.status ?? null)) : [];
  let costPromise: { maxEur: number; sentences: string[]; at: Date; seal: string } | null = null;
  if (promises.length) {
    if (user.role !== "owner") return { error: "Só o Emanuel (proprietário) pode aprovar uma resposta que promete algo que nos custa dinheiro." };
    const max = parseLocaleNumber(promiseMax);
    if (max === null || max < 0) return { error: `A resposta promete algo que pode custar dinheiro («${promises[0].slice(0, 160)}»). Escreva o máximo que autoriza, ou 0.` };
    costPromise = { maxEur: max, sentences: promises, at: now, seal: sealPromise({ caseId: String(c._id), reply, maxEur: max, at: now }) };
  }
  const set: Record<string, unknown> = {
    decision,
    costPromise,
    managerNote: note,
    decidedAt: now,
    decidedBy: new mongoose.Types.ObjectId(user.id),
  };
  if (decision === "aprovado_com_edicao" && editedReply) {
    set.proposedReply = editedReply;
    // A tradução continua a ser a do texto anterior: leva um aviso, para ninguém a ler como o que foi enviado.
    set.proposedReplyPt = ptAfterEdit(c.proposedReplyPt ?? "", c.proposedReply ?? "", editedReply);
  }
  // Só a confirmação na app torna a compensação executável pela rotina; rejeitar ou escalar não a confirma.
  const negotiatedEntry =
    check && check.error === null && check.negotiated && comp
      ? `Compensação negociada pelo Emanuel, fora do funil: ${comp.percent}%${
          comp.baseAmount ? ` de ${comp.baseAmount.toFixed(2)} pagos${comp.baseNote ? ` por ${comp.baseNote}` : " pelos artigos em causa"}` : ""
        } = ${comp.amount.toFixed(2)}. Marca dada na app.`
      : null;
  if (check && check.error === null) {
    set["compensation.status"] = "confirmada";
    set["compensation.confirmedAt"] = now;
    set["compensation.confirmedBy"] = new mongoose.Types.ObjectId(user.id);
    // Grava o nome certo do tipo ("reembolso" passa a reembolso_parcial).
    set["compensation.kind"] = check.kind;
    set["compensation.approvalSeal"] = sealCompensation({
      caseId: String(c._id), kind: check.kind, percent: comp!.percent, amount: comp!.amount, baseAmount: comp!.baseAmount ?? null, confirmedAt: now,
    });
    if (check.negotiated) {
      set["compensation.negotiatedAt"] = new Date();
      set["compensation.negotiatedBy"] = new mongoose.Types.ObjectId(user.id);
    }
  }
  if (decision === "escalado") {
    set.status = "escalar";
    // Vale para a encomenda inteira (cs-escalation.ts). Campo próprio: as rotinas limpam a decisão quando o cliente escreve.
    set.escalation = { at: now, by: new mongoose.Types.ObjectId(user.id), note, ...beforeEscalation(c) };
  }
  else if (decision === "rejeitado") set.status = "para_aprovar";
  else if (decision === "nao_responder") {
    // Nada se envia: a rotina da caixa arruma o email (Respondidos) e grava emailFiledAt.
    set.status = "resolvido";
    set.emailFiledAt = null;
  } else set.status = c.status === "reembolso" ? "reembolso" : "para_aprovar";
  // updateOne evita a validação do documento inteiro (dados antigos) a bloquear a decisão.
  const promiseEntry = costPromise
    ? `Custo autorizado pelo Emanuel na app para o que esta resposta promete: ${costPromise.maxEur ? `até ${eur(costPromise.maxEur)}` : "nenhum (0 €)"}.`
    : null;
  const entries = [negotiatedEntry, promiseEntry].filter((e): e is string => Boolean(e));
  const count = (c.timeline as unknown[] | undefined)?.length ?? 0;
  const push = entries.length ? { $push: { timeline: { $each: entries.map((summary, i) => ({ at: now, n: count + 1 + i, summary })) } } } : {};
  // O valor entra no filtro: se a rotina mudar a compensação entre a leitura e a gravação, nada fica confirmado.
  const guard = check ? { "compensation.status": comp!.status, "compensation.amount": comp!.amount, "compensation.kind": comp!.kind, "compensation.percent": comp!.percent } : {};
  // Decidir outra vez a mesma proposta não conta para o ensaio.
  const before = c.decision ? null : snapshot;
  const saved = await CsCase.updateOne({ _id: c._id, workspaceId: wid, ...guard }, { $set: set, ...push });
  if (!saved.matchedCount) return { error: "A compensação mudou entretanto e nada foi aprovado. Atualize a página." };

  // Contadores do template: só aprovações contam. "Sem edição" só quando a proposta não foi rejeitada
  // pelo Emanuel nem revista pelo Chefe desde o último envio (decisão de 19/12/2026); senão conta como editada.
  // Confirmar de novo uma aprovação já contada não conta outra vez.
  let field: TemplateCountField | null = null;
  if (c.templateId && oid(c.templateId) && !(held && wasApproved)) {
    if (decision === "aprovado") {
      field = templateCountField({
        decision,
        timeline: c.timeline as { at?: Date; role?: string; summary?: string }[] | undefined,
        sendState: c.sendState,
        rejectedAt: rejections.map((r) => r.createdAt as Date),
      });
    } else if (decision === "aprovado_com_edicao") field = "approvedEdited";
  }
  if (before) after(() => recordTrial(before, { decision, counted: field, at: now }));

  if (field) {
    await Promise.all([
      CsTemplate.updateOne({ _id: c.templateId, workspaceId: wid }, { $inc: { [field]: 1 } }),
      // Guarda o contador usado, para a reversão descontar no mesmo.
      CsCase.updateOne({ _id: c._id, workspaceId: wid }, { $set: { templateCountedAs: field } }),
    ]);
  }
  // Fica registado quando o Emanuel confirma uma compensação negociada fora do funil.
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: `decisao:${decision}`,
    note: negotiatedEntry ? `${note}${note ? " " : ""}[${negotiatedEntry}]` : note,
    reply: replyRecord(decision, c.proposedReply ?? "", c.proposedReplyPt ?? "", editedReply),
    actorId: new mongoose.Types.ObjectId(user.id),
  });
  // Sem revalidatePath: o ecrã mostra logo a decisão e relê a página um pouco depois.
  return { ok: true, at: now.toISOString() };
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

  const set: Record<string, unknown> = { decision: null, decidedAt: null, decidedBy: null, costPromise: null, managerNote: "", templateCountedAs: "" };
  if (c.decision === "nao_responder") {
    set.status = "para_aprovar";
    set.emailFiledAt = null;
  }
  // Uma compensação confirmada com a aprovação volta a ficar só proposta.
  if (comp?.status === "confirmada") {
    set["compensation.status"] = "proposta";
    set["compensation.confirmedAt"] = null;
    set["compensation.confirmedBy"] = null;
    set["compensation.approvalSeal"] = "";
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
  // Depois do evento: um ensaio que ainda esteja a correr vê-o e não fica gravado.
  await dropTrial(c._id, c.decidedAt).catch(() => undefined);
  return { ok: true };
}

/** Os casos da mesma encomenda (na mesma loja), com este incluído. */
async function orderCases(wid: mongoose.Types.ObjectId, c: { _id: mongoose.Types.ObjectId; store: string; orderNumber?: unknown }) {
  const self: EscalationSource = { id: String(c._id), store: c.store, orderNumber: plainText(c.orderNumber) };
  const numbers = self.orderNumber.match(/\d{3,}/g) ?? [];
  const rows = await CsCase.find({ workspaceId: wid, deletedAt: null, $or: [{ _id: c._id }, ...numbers.map((n) => ({ orderNumber: { $regex: `(^|\\D)${n}(\\D|$)` } }))] })
    .select("store orderNumber status decision escalation")
    .lean();
  return rows.filter((r) => sameOrder(self, { id: String(r._id), store: r.store, orderNumber: plainText(r.orderNumber) }));
}

/** Retira a marca de escalada à encomenda inteira. Os casos ainda parados nessa decisão voltam ao estado que tinham. */
export async function unescalateCsOrderAction(input: { caseId: string }): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = z.object({ caseId: z.string().min(1) }).safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOne({ _id: p.data.caseId, workspaceId: wid }).select("store orderNumber").lean();
  if (!c) return { error: "Caso não encontrado." };
  const marked = (await orderCases(wid, c)).filter((r) => isEscalatedAt(r.escalation));
  if (!marked.length) return { error: "Esta encomenda já não está escalada. Atualize a página." };
  for (const r of marked) {
    if (r.decision === "escalado" && r.status === "escalar") {
      // O filtro repete o que se leu: uma decisão tomada entretanto não se desfaz.
      await CsCase.updateOne(
        { _id: r._id, workspaceId: wid, decision: "escalado", status: "escalar" },
        { $set: stateBefore(r.escalation) },
      );
    }
    // Sem mexer na data do caso: retirar a marca não é trabalho feito nele.
    await CsCase.updateOne({ _id: r._id, workspaceId: wid }, { $set: { escalation: null } }, { timestamps: false });
  }
  await CsEvent.create({ workspaceId: wid, caseId: c._id, type: "escalado:retirado", note: "", actorId: new mongoose.Types.ObjectId(user.id) });
  return { ok: true };
}

const closeSchema = z.object({ caseId: z.string().min(1) });

/** Marca como tratado um caso escalado ou de reembolso, depois de o Emanuel o resolver. */
export async function closeCsCaseAction(input: z.infer<typeof closeSchema>): Promise<Result> {
  const { user, error } = await editor();
  if (error) return { error };
  const p = closeSchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOneAndUpdate({ _id: p.data.caseId, workspaceId: wid }, { $set: { status: "resolvido" } });
  if (!c) return { error: "Caso não encontrado." };
  // Tratado o último caso em aberto da encomenda, ela deixa de estar escalada.
  const order = await orderCases(wid, c);
  if (order.every((r) => isClosedCase(r.status))) {
    await CsCase.updateMany({ _id: { $in: order.map((r) => r._id) }, workspaceId: wid }, { $set: { escalation: null } }, { timestamps: false });
  }
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: "concluido",
    note: "",
    actorId: new mongoose.Types.ObjectId(user.id),
  });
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
  if (p.data.autoSend && templateAutoState({ number: t.number, autoSend: true, alwaysManual: false, approvedClean: t.approvedClean ?? 0 }) !== "ativo") {
    return { error: "Este template ainda não pode sair sozinho: faltam as aprovações ou as verificações na app." };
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
  // Ao enviar à Mia, o caso passa a aguardar o fornecedor (salvo com uma resposta ao cliente ainda por sair).
  if (p.data.status === "enviada") {
    const msg = await CsMiaMessage.findById(p.data.id).select("caseId").lean();
    if (msg?.caseId) await markCaseAskedMia(new mongoose.Types.ObjectId(user.workspaceId), msg.caseId, new Date());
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
    if (m.caseId) await markCaseAskedMia(wid, m.caseId, new Date());
  }
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}
