import mongoose, { Schema } from "mongoose";

/**
 * Estado da ponte WhatsApp (um só número, o da JEL). A sessão do WhatsApp fica
 * cifrada (AES-256-GCM, ENCRYPTION_KEY) e só a ponte no GitHub Actions a usa.
 */
const WhatsAppBridgeSchema = new Schema(
  {
    key: { type: String, required: true, default: "default" },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    /** parado = não liga; ligar = à espera do código no telemóvel; ler = ligado, lê de 15 em 15 min. */
    mode: { type: String, enum: ["parado", "ligar", "ler"], default: "parado" },
    /** Número do WhatsApp da JEL, só dígitos com indicativo. */
    phone: { type: String, default: "" },
    pairingRequestedAt: { type: Date, default: null },
    pairingCode: { type: String, default: "" },
    pairingCodeAt: { type: Date, default: null },
    /** Sessão do WhatsApp cifrada (opaca para a app). Pesa perto de 190 KB: quem não a usa lê sem ela (whatsapp-bridge-read.ts). */
    authState: { type: String, default: "" },
    linkedAt: { type: Date, default: null },
    lastRunAt: { type: Date, default: null },
    /** Última execução que leu mesmo as mensagens (lastRunAt também avança quando falha). */
    lastReadAt: { type: Date, default: null },
    lastResult: { type: String, default: "" },
    lastError: { type: String, default: "" },
    lastMessageAt: { type: Date, default: null },
    /**
     * Grupo do agente (jid): lido inteiro e passado sozinho para cs_mia_chat. Grupo interno da equipa (jid):
     * quem lá escreve conta como o nosso lado; todos os outros do grupo do agente contam como o fornecedor.
     */
    miaChatJid: { type: String, default: "" },
    teamChatJid: { type: String, default: "" },
    /** Grupo da PrimeFlow (jid), para pedir ajuda quando o agente não resolve. Tudo o que lá se escreve precisa do sim do Emanuel. */
    primeflowChatJid: { type: String, default: "" },
    /** Grupo da agência de anúncios (jid). Só recebe os pacotes enviados na Montagem. */
    agencyChatJid: { type: String, default: "" },
    /** Quem se identifica com @ nesse grupo: escolhido na página, porque só se sabe o nome de quem já lá escreveu. */
    primeflowContact: { jid: { type: String, default: "" }, name: { type: String, default: "" } },
    /**
     * Envio pela ponte (só o Emanuel muda): tudo_com_sim = cada mensagem precisa do sim dele;
     * sensiveis_com_sim = só dinheiro, reembolsos, reclamações e a 1.ª mensagem num grupo.
     */
    sendPolicy: { type: String, enum: ["tudo_com_sim", "sensiveis_com_sim"], default: "tudo_com_sim" },
    /** Responsável da tarefa ("user:<id>" ou "person:<id>") -> participante do grupo da equipa (jid), para a @menção. */
    taskMentions: [{ key: { type: String, required: true }, jid: { type: String, required: true }, _id: false }],
    /** Até onde a conferência de faturas já leu o que a ponte guardou (ids de whatsapp_documents e whatsapp_messages). */
    invoiceSyncDocId: { type: Schema.Types.ObjectId, default: null },
    invoiceSyncMsgId: { type: Schema.Types.ObjectId, default: null },
    /** Versão das regras de leitura das mensagens com que se leu pela última vez. */
    invoiceSyncVersion: { type: Number, default: 1 },
    invoiceSyncAt: { type: Date, default: null },
    /** Avisos ao Chefe por mensagens no grupo da equipa: último, quantos nesse dia (Lisboa) e o erro do último. */
    teamWakeAt: { type: Date, default: null },
    teamWakeDay: { type: String, default: "" },
    teamWakes: { type: Number, default: 0 },
    teamWakeError: { type: String, default: "" },
    /** Participantes do grupo da equipa (jid) a quem o Chefe está sempre atento, mesmo sem o chamarem. Escolhe-se na página. */
    teamHeardJids: [{ type: String }],
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "whatsapp_bridge" },
);

WhatsAppBridgeSchema.index({ key: 1 }, { unique: true });

export type WhatsAppBridgeDoc = mongoose.InferSchemaType<typeof WhatsAppBridgeSchema> & { _id: mongoose.Types.ObjectId };

export const WhatsAppBridge =
  (mongoose.models.WhatsAppBridge as mongoose.Model<WhatsAppBridgeDoc>) ||
  mongoose.model<WhatsAppBridgeDoc>("WhatsAppBridge", WhatsAppBridgeSchema);
