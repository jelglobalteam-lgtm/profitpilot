/**
 * Conversa do grupo do agente (Mia) lida pela ponte WhatsApp, em vez de exportada e importada à mão.
 * Funções puras: escolhem as mensagens do grupo e dão-lhes a mesma forma da exportação (.txt),
 * para seguirem o mesmo caminho da importação manual (cs_mia_chat, respostas ligadas, rascunhos enviados).
 *
 * Decisão do Emanuel (20/12/2026): não se escolhe quem é a Mia. O grupo lê-se inteiro, com o nome de quem
 * escreveu em cada mensagem, e a rotina interpreta o contexto. Só se separa o nosso lado (o número da JEL e
 * quem escreve no grupo interno da equipa) do lado do fornecedor (todos os outros), porque é isso que diz à
 * app que um pedido já foi enviado ou já teve resposta.
 */
import type { WhatsAppMessage } from "@/lib/cs-whatsapp";

/** Remetente usado para todas as mensagens do lado do fornecedor vindas da ponte (a importação compara por nome). */
export const BRIDGE_MIA_SENDER = "Fornecedor (ponte)";

export type BridgeChatRow = {
  chatJid: string;
  at: Date;
  text: string;
  fromMe: boolean;
  senderJid: string;
  senderName: string;
};

/** chatJid: grupo do agente; teamJids: participantes do nosso lado (vistos no grupo interno da equipa). */
export type MiaChatConfig = { chatJid: string; teamJids: Iterable<string> };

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

/** Mensagens de texto do grupo do agente, por ordem, com o nome de quem escreveu, prontas para a importação. */
export function miaChatFromBridge(rows: BridgeChatRow[], cfg: MiaChatConfig | null): WhatsAppMessage[] {
  if (!cfg?.chatJid) return [];
  const team = new Set(cfg.teamJids);
  return rows
    .filter((r) => r.chatJid === cfg.chatJid && r.text.trim().length > 0)
    .map((r) => {
      const ours = r.fromMe || team.has(r.senderJid);
      const who = r.fromMe ? "JEL" : r.senderName.replace(/^[~\s]+/, "").trim() || "Participante";
      return { at: r.at, sender: ours ? who : BRIDGE_MIA_SENDER, text: `${who}: ${r.text.trim()}` };
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Nomes dos grupos que a ponte escolhe sozinha quando ainda não estão configurados (decisão do Emanuel, 20/12/2026). */
export const DEFAULT_MIA_GROUP_NAME = "win win";
export const DEFAULT_TEAM_GROUP_NAME = "chefe jel";
export const DEFAULT_PRIMEFLOW_GROUP_NAME = "primeflow";

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** O grupo cujo nome contém `wanted` (sem acentos, maiúsculas, hífens ou pontuação). "" se nenhum ou mais de um. */
export function groupByName(chats: { jid: string; name: string; isGroup?: boolean | null }[], wanted: string): string {
  const w = norm(wanted);
  const found = chats.filter((c) => c.jid.endsWith("@g.us") && ` ${norm(c.name)} `.includes(` ${w} `));
  return found.length === 1 ? found[0].jid : "";
}

type ChatRow = { at: Date; from: string; text: string };

/** Diferença máxima de hora entre a mesma mensagem lida pela ponte (com segundos) e exportada (ao minuto). */
const SAME_MESSAGE_MS = 2 * 60_000;

const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** O mesmo texto, com ou sem o nome de quem escreveu à frente ("Nome: texto", como a ponte guarda)? */
function sameChatText(a: string, b: string): boolean {
  const [x, y] = [flat(a), flat(b)];
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (!short) return false;
  const named = /^[^:]{1,60}: /.exec(long);
  // Dois nomes diferentes para a mesma pessoa (o do WhatsApp e o da lista de contactos).
  const other = /^[^:]{1,60}: /.exec(short);
  return Boolean(named) && (long.slice(named![0].length) === short || (Boolean(other) && long.slice(named![0].length) === short.slice(other![0].length)));
}

/**
 * Mensagens que já estão guardadas com outra chave, porque chegaram pela outra via (ponte ou ficheiro exportado).
 * Cada mensagem guardada só serve para uma: dois "ok" seguidos continuam a ser dois. Devolve os índices das repetidas.
 */
export function repeatedMessages(incoming: ChatRow[], stored: ChatRow[]): Set<number> {
  const out = new Set<number>();
  const used = new Set<number>();
  const key = (m: ChatRow) => miaChatKey(m.at, m.from as "mia" | "emanuel", m.text);
  const exact = new Set(incoming.map(key));
  // As que têm a mesma chave já não duplicam (índice único): ficam fora das contas.
  stored.forEach((s, i) => exact.has(key(s)) && used.add(i));
  const storedKeys = new Set(stored.map(key));
  incoming.forEach((m, i) => {
    if (storedKeys.has(key(m))) return;
    let best = -1;
    stored.forEach((s, j) => {
      const gap = Math.abs(s.at.getTime() - m.at.getTime());
      if (used.has(j) || s.from !== m.from || gap > SAME_MESSAGE_MS || !sameChatText(s.text, m.text)) return;
      if (best < 0 || gap < Math.abs(stored[best].at.getTime() - m.at.getTime())) best = j;
    });
    if (best >= 0) {
      used.add(best);
      out.add(i);
    }
  });
  return out;
}

/** Linhas da exportação que não dizem nada (anexo sem legenda, mensagem apagada). */
const EMPTY_LINE = /^(?:<[^>]*(?:omitid|omitted)[^>]*>|\S+ (?:omitid[oa]|omitted)|esta mensagem foi eliminada\.?|this message was deleted\.?)$/i;

/**
 * Conversa exportada à mão, na forma da ponte: só o que chegou depois do que a app já tem, com o nome de quem escreveu,
 * e o lado do fornecedor junto. `ours`: remetentes da JEL. As horas do ficheiro são as de Lisboa (`toUtc`).
 */
export function miaChatFromExport(messages: WhatsAppMessage[], opts: { ours: string[]; readUntil: Date | null; toUtc: (d: Date) => Date }): WhatsAppMessage[] {
  const ours = new Set(opts.ours);
  const from = opts.readUntil ? opts.readUntil.getTime() - SAME_MESSAGE_MS : 0;
  return messages
    .map((m) => ({ ...m, at: opts.toUtc(m.at), text: m.text.trim() }))
    .filter((m) => m.text && !EMPTY_LINE.test(m.text) && m.at.getTime() >= from)
    .map((m) => ({ at: m.at, sender: ours.has(m.sender) ? m.sender : BRIDGE_MIA_SENDER, text: `${m.sender}: ${m.text}` }));
}
