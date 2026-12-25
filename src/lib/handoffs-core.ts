/**
 * Recados entre agentes (pedido do Emanuel, 25/12/2026): o que uma rotina deixa para outra fica escrito, com
 * destinatário e prazo, e o controlo de falhas avisa se ninguém o ler ou fechar. Sem base de dados, para se testar.
 */

export const AGENTS: Record<string, string> = {
  chefe: "Chefe",
  rivasylt: "Rotina RivaSylt",
  "essenza-vera": "Rotina Essenza Vera",
  "monique-amsterdam": "Rotina Monique Amsterdam",
  "marlow-and-co": "Rotina Marlow & Co",
  validacao: "Validação do Chefe",
  diaria: "Diária do atendimento",
  supply_chain: "Supply Chain",
  envios: "Envios aprovados",
  mensagens_mia: "Mensagens da Mia",
};
export const AGENT_IDS = Object.keys(AGENTS);
export const agentName = (id: string) => (Object.hasOwn(AGENTS, id) ? AGENTS[id] : id);

const HOUR = 3_600_000;
/** Um dia e duas horas: cobre as rotinas que só correm uma vez por dia. */
export const DEFAULT_DUE_MS = 26 * HOUR;
const MAX_DUE_MS = 14 * 24 * HOUR;
export const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

export type NewHandoff = { from: string; to: string; ref: string; text: string; dueAt: Date };

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** Devolve o recado pronto a gravar, ou a razão por que não serve. */
export function parseHandoff(args: Record<string, unknown>, now: Date): NewHandoff | { error: string } {
  const [from, to, ref, text] = [clean(args.de), clean(args.para), clean(args.assunto), clean(args.pedido)];
  for (const [field, id] of [["de", from], ["para", to]] as const) {
    if (!Object.hasOwn(AGENTS, id)) return { error: `'${field}' tem de ser um destes: ${AGENT_IDS.join(", ")}.` };
  }
  if (from === to) return { error: "O recado é para outro agente: o que é seu faz-se nesta execução." };
  if (!ref || ref.length > 80) return { error: "Falta o assunto: o número da encomenda ou até 80 letras." };
  if (text.length < 15 || text.length > 600) return { error: "O pedido tem de dizer o que fazer, entre 15 e 600 letras." };
  if (EMAIL.test(`${ref} ${text}`)) return { error: "Sem emails nem outros dados de clientes: só o número da encomenda." };
  const due = args.prazo == null || args.prazo === "" ? new Date(now.getTime() + DEFAULT_DUE_MS) : new Date(String(args.prazo));
  const wait = due.getTime() - now.getTime();
  if (!(wait > 0 && wait <= MAX_DUE_MS)) return { error: "O prazo tem de ser uma data e hora ISO, depois de agora e até 14 dias." };
  return { from, to, ref, text, dueAt: due };
}

/** Para comparar assuntos: "#1001 " e "1001" são o mesmo. */
export const refKey = (ref: string) => ref.toLowerCase().replace(/[#\s]+/g, "");
