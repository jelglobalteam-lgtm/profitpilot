/**
 * Conversa da Mia lida pela ponte WhatsApp, em vez de exportada e importada à mão.
 * Funções puras: escolhem as mensagens do grupo da Mia e dão-lhes a mesma forma da exportação (.txt),
 * para seguirem o mesmo caminho da importação manual (cs_mia_chat, respostas ligadas, rascunhos enviados).
 */
import type { WhatsAppMessage } from "@/lib/cs-whatsapp";

/** Nome usado como remetente das mensagens da Mia vindas da ponte (a importação compara por nome). */
export const BRIDGE_MIA_SENDER = "Mia (ponte)";

export type BridgeChatRow = {
  chatJid: string;
  at: Date;
  text: string;
  fromMe: boolean;
  senderJid: string;
  senderName: string;
};

export type MiaChatConfig = { chatJid: string; senderJid: string };

/**
 * Chave que evita duplicados em cs_mia_chat (igual para a importação manual e para a ponte).
 * A hora conta ao minuto, como na exportação do WhatsApp: a mesma mensagem lida pela ponte (com segundos)
 * e importada depois à mão dá a mesma chave.
 */
export function miaChatKey(at: Date, from: "mia" | "emanuel", text: string): string {
  const t = text.trim().slice(0, 4000);
  const minute = Math.floor(at.getTime() / 60_000) * 60_000;
  return `${minute}|${from}|${t.length}|${t.slice(0, 60)}`;
}

/**
 * Mensagens do grupo da Mia com texto, por ordem, prontas para a importação.
 * A Mia é reconhecida pelo identificador do remetente (o nome pode mudar); tudo o resto conta como nosso lado.
 */
export function miaChatFromBridge(rows: BridgeChatRow[], cfg: MiaChatConfig | null): WhatsAppMessage[] {
  if (!cfg?.chatJid || !cfg.senderJid) return [];
  return rows
    .filter((r) => r.chatJid === cfg.chatJid && r.text.trim().length > 0)
    .map((r) => ({
      at: r.at,
      sender: !r.fromMe && r.senderJid === cfg.senderJid ? BRIDGE_MIA_SENDER : r.fromMe ? "JEL" : r.senderName || "Participante",
      text: r.text,
    }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Remetentes distintos de um grupo (sem o próprio número), para escolher qual é a Mia. */
export function groupSenders(rows: { senderJid: string; senderName: string; fromMe: boolean }[]): { jid: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const r of rows) {
    if (r.fromMe || !r.senderJid) continue;
    if (!seen.has(r.senderJid) || (!seen.get(r.senderJid) && r.senderName)) seen.set(r.senderJid, r.senderName);
  }
  return [...seen.entries()].map(([jid, name]) => ({ jid, name: name || "Participante" })).sort((a, b) => a.name.localeCompare(b.name));
}
