import mongoose, { Schema } from "mongoose";
import { MiaAskedSchema } from "@/models/MiaAsked";

/**
 * Mensagens a enviar pela ponte WhatsApp (v1: só para o grupo da Mia).
 * Nada sai sem estar "aprovada": aprova o Emanuel na app, ou a política "sensiveis_com_sim"
 * (ligada por ele) para mensagens operacionais, ou o servidor nos pedidos "envio_junto" e "lista_diaria" (Emanuel, 22 e 23/12/2026). A ponte leva as aprovadas na execução seguinte (até 15 min).
 */
const WhatsAppOutboxSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    chatJid: { type: String, required: true },
    /** O que sai no WhatsApp (para a Mia, em inglês). */
    text: { type: String, required: true },
    /** Tradução em português, para o Emanuel ver o que aprova (vazio quando o texto já é português). */
    textPt: { type: String, default: "" },
    /** Impressão digital do texto (textHash), para reconhecer a mensagem quando a ponte a lê de volta. */
    hash: { type: String, required: true },
    category: { type: String, enum: ["dinheiro", "reembolso", "reclamacao", "operacional"], required: true },
    /** "" = mensagem normal; "lembrete" = lembrete de tarefas; "tarefa" = confirmação de tarefa criada; "colecao" = contagem para a próxima coleção; "ber" = produtos com BER acima de 2; "por_aprovar" = aviso de mensagens à Mia por aprovar; "custo" = aviso de um custo da Mia à espera de autorização; "envio_junto" = pedido à Mia para juntar partes, escrito e verificado pelo servidor; "lista_diaria" = encomendas do dia para a Mia, idem (ref = dia e loja); "resumo" = coleções aprovadas, publicadas e enviadas na véspera; "agencia" = pacote para a agência (ref = agency_packages); "resposta" = resposta a um pedido do grupo da equipa (whatsapp_asks). */
    kind: { type: String, enum: ["", "lembrete", "tarefa", "colecao", "casos", "envio_junto", "lista_diaria", "resposta", "ber", "por_aprovar", "custo", "agencia", "resumo"], default: "" },
    /** Referência do lembrete (responsável da tarefa), para substituir o de ontem ainda por aprovar; nas respostas, o id do pedido. */
    ref: { type: String, default: "" },
    /** Encomendas e situação das partes de um "envio_junto" ou "lista_diaria", para não repetir o mesmo pedido. Num aviso "por_aprovar" ou "custo", as mensagens de que já se avisou. */
    orderKeys: [{ type: String }],
    /** Participantes mencionados (@) na mensagem. */
    mentions: [{ type: String }],
    /** Só nas respostas: tipo e a mensagem que cita. seenAt vale também para os textos livres para a equipa: até onde o grupo tinha sido lido. */
    replyType: { type: String, enum: ["", "resposta", "a_avaliar", "pergunta", "depende_emanuel"], default: "" },
    seenAt: { type: Date, default: null },
    quote: {
      msgId: { type: String, default: "" },
      participant: { type: String, default: "" },
      text: { type: String, default: "" },
    },
    /** Porque precisa (ou não) do sim, guardado ao pedir. */
    why: { type: String, default: "" },
    status: {
      type: String,
      enum: ["por_aprovar", "aprovada", "a_enviar", "enviada", "por_confirmar", "falhou", "cancelada"],
      default: "por_aprovar",
    },
    /** Quem pediu: "emanuel" (na app), "chefe" ou o nome da rotina (pelo conector). */
    requestedBy: { type: String, default: "" },
    /** Porque se envia (aparece ao Emanuel ao aprovar). */
    reason: { type: String, default: "" },
    /** Custo que a mensagem aceita, com as palavras do Emanuel que o autorizam (cost-guard-core.ts) ou a autorização dada na app. null = nenhum. */
    cost: {
      type: new Schema(
        {
          maxEur: Number, what: String, orders: [String], quote: String, saidAt: Date, messageId: String,
          /** Autorizado na app, com o pagamento do cliente (mia-cost.ts). O registo completo está em mia_cost_authorizations. */
          app: {
            type: new Schema({ authId: String, at: Date, payment: String, seal: String }, { _id: false }),
            default: undefined,
          },
        },
        { _id: false },
      ),
      default: null,
    },
    /** Pedidos à Mia (cs_mia_messages) que esta mensagem leva; passam a "enviada" só quando a ponte confirma. */
    miaMessageIds: [{ type: Schema.Types.ObjectId, ref: "CsMiaMessage" }],
    /** Aprovação: utilizador da app ("emanuel"), "politica" quando seguiu sozinha, "conversa" por palavras dele no chat do projeto, ou "custo_app" com o custo autorizado na app. */
    approvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    approvedHow: { type: String, enum: ["", "emanuel", "politica", "conversa", "pacote", "custo_app"], default: "" },
    /** Só em "conversa": palavras exatas dele, quando as escreveu, id da mensagem dele e quem as registou. */
    approvalQuote: { type: String, default: "" },
    approvalSaidAt: { type: Date, default: null },
    approvalMessageId: { type: String, default: "" },
    approvalBy: { type: String, default: "" },
    approvedAt: { type: Date, default: null },
    /** Selo da app sobre o texto e o custo aprovados (approval-seal.ts): sem ele, a mensagem à Mia não sai. */
    approvalSeal: { type: String, default: "" },
    /** Dia de Lisboa da aprovação automática (limite diário). */
    autoDay: { type: String, default: "" },
    claimedAt: { type: Date, default: null },
    claimedRun: { type: String, default: "" },
    sentAt: { type: Date, default: null },
    waMsgId: { type: String, default: "" },
    error: { type: String, default: "" },
    /** Comparação com o que já se escreveu à mão no grupo (mia-asked.ts). Os resultados estão em MiaAsked.ts. */
    asked: { type: MiaAskedSchema, default: null },
    cancelledBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "whatsapp_outbox" },
);

WhatsAppOutboxSchema.index({ workspaceId: 1, status: 1, approvedAt: 1 });
WhatsAppOutboxSchema.index({ workspaceId: 1, createdAt: -1 });

export type WhatsAppOutboxDoc = mongoose.InferSchemaType<typeof WhatsAppOutboxSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const WhatsAppOutbox =
  (mongoose.models.WhatsAppOutbox as mongoose.Model<WhatsAppOutboxDoc>) ||
  mongoose.model<WhatsAppOutboxDoc>("WhatsAppOutbox", WhatsAppOutboxSchema);
