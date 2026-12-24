"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { storedCompensationSealed } from "@/lib/compensation-hold";
import { payFilter, payStep } from "@/lib/compensation-pay-core";
import { payCaseCompensation, reconcileCaseCompensation } from "@/lib/compensation-run";
import { automationsBelongTo, loadPause } from "@/lib/automation-pause";
import { asksWhenToSend, sendNow, WAIT_FOR_MONEY } from "@/lib/cs-compensation";
import { replyHold } from "@/lib/reply-hold";
import { revertFilter } from "@/lib/cs-revert-core";
import { storeGql } from "@/lib/shop-gql";
import { sealCompensation, sealPromise, sealReply } from "@/lib/approval-seal";
import { eur, scanReplyPromises } from "@/lib/cost-guard-core";
import { parseLocaleNumber } from "@/lib/parse-number";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { CsCase } from "@/models/CsCase";
import { CsTemplate } from "@/models/CsTemplate";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { CsEvent } from "@/models/CsEvent";
import { templateAutoState } from "@/lib/cs-auto-templates";
import { CS_QUICK_ACTIONS, type CsStoreKey } from "@/lib/cs-types";
import { markCaseAskedMia } from "@/lib/cs-mia-sent";
import { templateCountField, type TemplateCountField } from "@/lib/cs-template-count";

type Result = { ok?: boolean; error?: string };

async function editor() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (roleRank(user.role) < roleRank("editor")) return { user: null as never, error: "Sem permissão." };
  return { user, error: null };
}

const oid = (s: string) => mongoose.isValidObjectId(s);

/** Desconta do template a aprovação que lhe tinha sido somada. */
async function uncountTemplate(c: { _id: unknown; templateId?: unknown; templateCountedAs?: string | null; decision?: string | null }, wid: mongoose.Types.ObjectId) {
  if (!c.templateId || !oid(String(c.templateId))) return;
  const counted = c.templateCountedAs;
  const field = counted === "approvedClean" || counted === "approvedEdited" ? counted : c.decision === "aprovado" ? "approvedClean" : "approvedEdited";
  await CsTemplate.updateOne({ _id: c.templateId, workspaceId: wid, [field]: { $gt: 0 } }, { $inc: { [field]: -1 } });
}

const decideSchema = z.object({
  caseId: z.string().min(1),
  decision: z.enum(["aprovado", "aprovado_com_edicao", "rejeitado", "escalado", "nao_responder"]),
  note: z.string().max(4000).default(""),
  editedReply: z.string().max(10000).optional(),
  /** O texto e o email do cliente que ele tinha no ecrã: aprova-se o que se viu. */
  seenReply: z.string().max(20000).optional(),
  seenEmail: z.string().max(320).optional(),
  /** Máximo que autoriza gastar com o que a resposta promete (0 = nada). */
  promiseMax: z.string().max(20).optional(),
  /** Com uma devolução por fazer: o email espera por ela, ou sai já (sendNow, com a devolução que ele viu). */
  moneyChoice: z.string().max(200).optional(),
});

/**
 * Regista a decisão do Emanuel. Não envia nada: o Claude lê as decisões
 * (cs_cases) e responde no email. Aprovar um email nunca devolve dinheiro: isso
 * só o botão «Devolver» faz (payCompensationAction).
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

  const { decision, note, editedReply, promiseMax, seenReply, seenEmail } = p.data;
  const approving = decision === "aprovado" || decision === "aprovado_com_edicao";
  const comp = c.compensation;
  const wasApproved = c.decision === "aprovado" || c.decision === "aprovado_com_edicao";
  const waiting = wasApproved && (c.status === "para_aprovar" || c.status === "reembolso");
  // Sem o selo, a aprovação não vale nem sai: pode rejeitar-se sem a reverter primeiro.
  if (waiting && !approving && !replyHold(c)) return { error: "Reverta primeiro a aprovação deste caso." };
  // Já aprovado e ainda por enviar: aprovar outra vez não muda nada, só confunde. A rotina limpa a decisão quando escreve
  // nova proposta. Sem o selo da app a aprovação não vale, e então aprova-se de novo.
  if (waiting && !replyHold(c)) {
    return { error: "Este caso já está aprovado e a aguardar envio pela rotina. Não é preciso aprovar outra vez." };
  }
  if (approving && (seenReply !== (c.proposedReply ?? "") || seenEmail !== (c.customerEmail ?? ""))) {
    return { error: "O texto ou o email do cliente mudaram entretanto e nada foi aprovado. Atualize a página e leia outra vez." };
  }
  // Com uma devolução por fazer, o email espera por ela, a não ser que o proprietário o mande sair já.
  let moneyChoice = "";
  if (approving && comp && comp.status !== "executada") {
    moneyChoice = asksWhenToSend(comp.status) ? (p.data.moneyChoice ?? "") : WAIT_FOR_MONEY;
    if (moneyChoice !== WAIT_FOR_MONEY && moneyChoice !== sendNow(comp)) {
      return { error: "A devolução deste caso mudou entretanto e nada foi aprovado. Atualize a página e diga se o email sai já ou espera por ela." };
    }
    if (moneyChoice !== WAIT_FOR_MONEY && user.role !== "owner") {
      return { error: "Só o Emanuel (proprietário) pode mandar sair o email antes da devolução. Pode aprovar com «Enviar só depois da devolução»." };
    }
  }
  // Uma resposta que promete um reenvio, um gasto nosso ou um reembolso só se aprova com o máximo que ele autoriza.
  const now = new Date();
  const reply = decision === "aprovado_com_edicao" && editedReply ? editedReply : (c.proposedReply ?? "");
  const promises = approving ? scanReplyPromises(reply, comp?.status ?? null) : [];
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
    replySeal: approving
      ? sealReply({ caseId: String(c._id), reply, customerEmail: c.customerEmail ?? "", store: c.store, moneyChoice, decidedAt: now })
      : "",
    moneyChoice,
  };
  if (decision === "aprovado_com_edicao" && editedReply) set.proposedReply = editedReply;
  if (decision === "escalado") set.status = "escalar";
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
  const count = (c.timeline as unknown[] | undefined)?.length ?? 0;
  const push = promiseEntry ? { $push: { timeline: { at: now, n: count + 1, summary: promiseEntry } } } : {};
  // O selo é deste texto e deste cliente: se a rotina os mudar entre a leitura e a gravação, nada fica aprovado.
  const same = (v: string | null | undefined) => v || { $in: ["", null] };
  const guard = approving ? { proposedReply: same(c.proposedReply), customerEmail: same(c.customerEmail), store: c.store, decidedAt: c.decidedAt ?? null } : {};
  const saved = await CsCase.updateOne({ _id: c._id, workspaceId: wid, ...guard }, { $set: set, ...push });
  if (!saved.matchedCount) return { error: "O caso mudou entretanto e nada foi aprovado. Atualize a página." };

  // Contadores do template: só aprovações contam. "Sem edição" só quando a proposta não foi rejeitada
  // pelo Emanuel nem revista pelo Chefe desde o último envio (decisão de 19/12/2026); senão conta como editada.
  // Aprovar de novo uma aprovação já contada não conta outra vez.
  if (c.templateId && oid(c.templateId) && !waiting) {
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

  // Rejeitar uma aprovação que já não valia desconta-a do template, como reverter.
  if (waiting && !approving && c.templateCountedAs) {
    const claimed = await CsCase.updateOne({ _id: c._id, workspaceId: wid, templateCountedAs: c.templateCountedAs }, { $set: { templateCountedAs: "" } });
    if (claimed.modifiedCount) await uncountTemplate(c, wid);
  }

  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: `decisao:${decision}`,
    note,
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
  // Reverter é só do email: uma devolução já feita fica como está.
  if (comp?.status === "em_execucao") {
    return { error: "A devolução está a ser feita neste momento. Espere que acabe para reverter o email." };
  }

  const set: Record<string, unknown> = { decision: null, decidedAt: null, decidedBy: null, replySeal: "", moneyChoice: "", costPromise: null, managerNote: "", templateCountedAs: "" };
  if (c.decision === "nao_responder") {
    set.status = "para_aprovar";
    set.emailFiledAt = null;
  }
  // Uma compensação confirmada e por fazer volta a ficar só proposta.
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
    { _id: c._id, workspaceId: wid, ...revertFilter(c) },
    { $set: set, $push: { timeline: { at: new Date(), n: nextN, summary } } },
  );
  if (r.modifiedCount === 0) return { error: "O caso mudou entretanto (o email pode já ter saído ou a devolução ter começado). Atualize a página." };

  // A aprovação tinha somado um ao template; ao reverter, desconta-se.
  if (approved) await uncountTemplate(c, wid);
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

const paySchema = z.object({
  caseId: z.string().min(1),
  /** Valor, tipo, percentagem e base que ele tinha no ecrã. */
  seenAmount: z.string().max(20),
  seenKey: z.string().max(80),
  /** Marca "negociada pelo Emanuel": obrigatória fora do funil ou com base negociada. */
  negotiated: z.boolean().default(false),
});

/**
 * Botão «Devolver X € agora»: a única confirmação de uma compensação, e faz-se logo, uma única vez. Só o proprietário,
 * nesta app: nenhum conector chega aqui. Serve também depois de o email ter saído.
 */
export async function payCompensationAction(input: z.input<typeof paySchema>): Promise<Result & { message?: string }> {
  const { user, error } = await editor();
  if (error) return { error };
  if (user.role !== "owner") return { error: "Só o Emanuel (proprietário) pode devolver dinheiro." };
  const p = paySchema.safeParse(input);
  if (!p.success || !oid(p.data.caseId)) return { error: "Dados inválidos." };
  if (!(await automationsBelongTo(user.workspaceId!))) return { error: "Esta conta não pode devolver dinheiro." };
  // Antes de confirmar seja o que for: com «Parar tudo», o caso fica exatamente como estava.
  const pause = await loadPause("compensacoes");
  if (pause.paused) return { error: "Os reembolsos e créditos estão parados na página Automações. Nada foi feito. Retome-os e carregue outra vez." };

  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const c = await CsCase.findOne({ _id: p.data.caseId, workspaceId: wid, deletedAt: null });
  const comp = c?.compensation;
  if (!c || !comp) return { error: "Este caso não tem nenhuma devolução." };
  const now = new Date();
  const id = String(c._id);
  const k = { kind: comp.kind, percent: comp.percent, amount: comp.amount, baseAmount: comp.baseAmount ?? null, status: comp.status, startedAt: comp.startedAt ?? null };
  const next = payStep({
    comp: k,
    sealed: storedCompensationSealed(id, comp),
    store: c.store as CsStoreKey,
    role: user.role,
    negotiated: p.data.negotiated,
    seenAmount: p.data.seenAmount,
    seenKey: p.data.seenKey,
    now,
  });
  if (next.step === "erro") return { error: next.error };
  const refresh = () => revalidatePath("/operacao/atendimento");
  if (next.step === "conferir") {
    try {
      const r = await reconcileCaseCompensation(storeGql(), id);
      refresh();
      return r.done ? { ok: true, message: "Já estava feita no Shopify. Ficou registada." } : { error: r.why ?? r.message };
    } catch (e) {
      return { error: `Não foi possível ler o Shopify (${e instanceof Error ? e.message : "sem resposta"}). Nada mudou.` };
    }
  }

  if (next.step === "confirmar") {
    const { kind, negotiated } = next.check;
    const by = new mongoose.Types.ObjectId(user.id);
    const summary = negotiated
      ? `Compensação negociada pelo Emanuel, fora do funil: ${k.percent}%${
          k.baseAmount ? ` de ${k.baseAmount.toFixed(2)} pagos${comp.baseNote ? ` por ${comp.baseNote}` : " pelos artigos em causa"}` : ""
        } = ${k.amount.toFixed(2)}. Marca dada na app.`
      : `Compensação de ${k.percent}% (${k.amount.toFixed(2)}) confirmada pelo Emanuel no botão da app.`;
    const saved = await CsCase.updateOne(
      { _id: c._id, workspaceId: wid, ...payFilter(k) },
      {
        $set: {
          "compensation.status": "confirmada",
          "compensation.confirmedAt": now,
          "compensation.confirmedBy": by,
          // Grava o nome certo do tipo ("reembolso" passa a reembolso_parcial).
          "compensation.kind": kind,
          "compensation.approvalSeal": sealCompensation({ caseId: id, kind, percent: k.percent, amount: k.amount, baseAmount: k.baseAmount, confirmedAt: now }),
          "compensation.negotiatedAt": negotiated ? now : null,
          "compensation.negotiatedBy": negotiated ? by : null,
          "compensation.error": "",
        },
        $push: { timeline: { at: now, n: ((c.timeline as unknown[] | undefined)?.length ?? 0) + 1, summary } },
      },
    );
    if (!saved.modifiedCount) return { error: "A compensação mudou entretanto e nada foi feito. Atualize a página." };
    await CsEvent.create({ workspaceId: wid, caseId: c._id, type: "compensacao:confirmada", note: summary, actorId: by });
  }
  const r = await payCaseCompensation(storeGql(), id);
  refresh();
  return r.done ? { ok: true, message: "Feita no Shopify." } : { error: `Não ficou feita: ${r.why ?? r.message}` };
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
  await CsEvent.create({
    workspaceId: wid,
    caseId: c._id,
    type: "concluido",
    note: "",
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
