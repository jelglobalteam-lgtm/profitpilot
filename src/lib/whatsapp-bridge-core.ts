import { z } from "zod";

/** Regras puras da ponte WhatsApp (sem base de dados), para se poderem testar. */

export const WHATSAPP_OIDC_AUDIENCE = "profitpilot-whatsapp";
export const WHATSAPP_REPO = {
  repository: "jelglobalteam-lgtm/profitpilot",
  repositoryId: "1295199631",
  repositoryOwnerId: "301723130",
  workflowPath: ".github/workflows/whatsapp-ponte.yml",
  ref: "refs/heads/main",
  events: ["schedule", "workflow_dispatch"],
} as const;

/** Um pedido de ligação vale 2 horas: depois disso a ponte deixa de tentar. */
export const PAIRING_WINDOW_MS = 2 * 3_600_000;
/** O código de 8 letras do WhatsApp dura poucos minutos. */
export const PAIRING_CODE_TTL_MS = 3 * 60_000;
/** Sem notícias da ponte há mais de 1 hora = algo está parado. */
export const BRIDGE_STALE_MS = 60 * 60_000;

export type BridgeMode = "parado" | "ligar" | "ler";

/** Só dígitos com indicativo. Um número português de 9 dígitos (2…, 3… ou 9…) ganha o 351. */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, "").replace(/^00/, "");
  if (/^[239]\d{8}$/.test(digits)) digits = `351${digits}`;
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

export function startMode(
  b: { mode?: string | null; pairingRequestedAt?: Date | null; authState?: string | null } | null,
  now: Date,
): BridgeMode {
  if (!b) return "parado";
  if (b.mode === "ligar") {
    const at = b.pairingRequestedAt?.getTime() ?? 0;
    return now.getTime() - at <= PAIRING_WINDOW_MS ? "ligar" : "parado";
  }
  if (b.mode === "ler") return b.authState ? "ler" : "parado";
  return "parado";
}

const message = z.object({
  chatJid: z.string().min(3).max(200),
  msgId: z.string().min(1).max(200),
  isGroup: z.boolean(),
  fromMe: z.boolean(),
  senderJid: z.string().max(200),
  senderName: z.string().max(200),
  at: z.string().datetime(),
  kind: z.string().max(30),
  text: z.string().max(20000),
  fileName: z.string().max(300),
  mimetype: z.string().max(100),
  fileLength: z.number().nonnegative().optional(),
  /** Anexos: referência para voltar a descarregar (gzip + base64), opaca para a app. */
  media: z.string().max(60000).optional(),
  /** Menciona o número da JEL ou cita uma mensagem dele. */
  aoChefe: z.boolean().optional(),
  /** Endereço de quem escreveu tal como veio, para citar a mensagem. */
  participante: z.string().max(200).optional(),
});

/** Documento até 3 MB (em base64 cabe no limite de 4,5 MB de um pedido na Vercel). */
export const DOC_MAX_BYTES = 3_000_000;

export const bridgeRequest = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("inicio") }),
  z.object({ acao: z.literal("codigo"), codigo: z.string().regex(/^[A-Z0-9-]{8,9}$/i) }),
  z.object({
    acao: z.literal("guardar"),
    mensagens: z.array(message).max(500),
    grupos: z
      .array(
        z.object({
          jid: z.string().min(3).max(200),
          nome: z.string().max(300),
          /** Só do grupo pedido em "membrosDe" no início. */
          membros: z.array(z.object({ jid: z.string().min(3).max(200), telefone: z.string().max(30) })).max(1100).optional(),
        }),
      )
      .max(1000),
    /** Mensagens que quem as escreveu apagou para todos. */
    apagadas: z.array(z.object({ chatJid: z.string().min(3).max(200), msgId: z.string().min(1).max(200) })).max(200).default([]),
    /** Sessão do WhatsApp (gzip + base64), opaca para a app. Até ~3 MB. */
    estado: z.string().max(3_000_000).optional(),
  }),
  z.object({
    acao: z.literal("documento"),
    mensagem: message,
    /** Ficheiro dentro de um zip (vazio = o próprio documento). */
    parte: z.string().max(300).default(""),
    indice: z.number().int().nonnegative().default(0),
    total: z.number().int().positive().max(1000).default(1),
    base64: z.string().min(4).max(Math.ceil((DOC_MAX_BYTES * 4) / 3) + 8),
  }),
  z.object({
    /** Anexo conferido sem partes novas: a app só regista quantas partes úteis tem. */
    acao: z.literal("total"),
    mensagem: message,
    total: z.number().int().nonnegative().max(1000),
  }),
  z.object({
    /** Grupo lido e entregue: a app dá as respostas prontas e diz se a ponte deve ficar ligada. */
    acao: z.literal("conversa"),
  }),
  z.object({
    /** Grupos lidos e entregues: a app dá as mensagens aprovadas para a Mia e para o grupo da PrimeFlow. */
    acao: z.literal("enviar_mia"),
  }),
  z.object({
    /** Resultado do envio de uma mensagem da fila (whatsapp_outbox). */
    acao: z.literal("enviado"),
    id: z.string().regex(/^[a-f0-9]{24}$/),
    waMsgId: z.string().max(200).optional(),
    erro: z.string().max(300).optional(),
    /** Não chegou a tentar enviar (sem ligação): volta a "aprovada" para a execução seguinte. */
    voltar: z.boolean().optional(),
  }),
  z.object({
    acao: z.literal("fim"),
    resultado: z.enum(["ligado", "lido", "por_ligar", "desligado", "erro"]),
    erro: z.string().max(300).optional(),
  }),
]);

export type BridgeRequest = z.infer<typeof bridgeRequest>;
export type BridgeMessageInput = z.infer<typeof message>;

/** Estado depois do fim de uma execução. */
export function modeAfterRun(current: BridgeMode, resultado: string): BridgeMode {
  if (resultado === "desligado") return "parado";
  if (resultado === "ligado" || resultado === "lido") return "ler";
  return current;
}

export type BridgeStatus = "desligado" | "a_ligar" | "ligado" | "parado_sem_noticias" | "erro";

export function bridgeStatus(
  b: { mode?: string | null; lastRunAt?: Date | null; lastResult?: string | null; pairingRequestedAt?: Date | null; authState?: string | null } | null,
  now: Date,
): BridgeStatus {
  const mode = startMode(b, now);
  if (mode === "parado") return "desligado";
  if (mode === "ligar") return "a_ligar";
  if (b?.lastResult === "erro") return "erro";
  const last = b?.lastRunAt?.getTime() ?? 0;
  return now.getTime() - last > BRIDGE_STALE_MS ? "parado_sem_noticias" : "ligado";
}

/** Sem leitura há mais do que isto, a app propõe importar a conversa da Mia à mão. */
export const MANUAL_IMPORT_AFTER_MS = 2 * 60 * 60_000;

/** A ponte deixou de ler (desligada, ou sem uma leitura com sucesso há mais de 2 horas)? */
export function readingStopped(b: { mode?: string | null; lastReadAt?: Date | null; lastRunAt?: Date | null } | null, now: Date): boolean {
  if (b?.mode !== "ler") return true;
  const last = (b.lastReadAt ?? b.lastRunAt)?.getTime() ?? 0;
  return now.getTime() - last > MANUAL_IMPORT_AFTER_MS;
}

export function pairingCodeVisible(b: { pairingCode?: string | null; pairingCodeAt?: Date | null } | null, now: Date): string | null {
  if (!b?.pairingCode || !b.pairingCodeAt) return null;
  return now.getTime() - b.pairingCodeAt.getTime() <= PAIRING_CODE_TTL_MS ? b.pairingCode : null;
}

/** "ABCD1234" -> "ABCD-1234", como o WhatsApp mostra. */
export function formatPairingCode(code: string): string {
  const c = code.replace(/-/g, "").toUpperCase();
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}
