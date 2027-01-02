/** Regras do botão «Parar tudo», sem base de dados, para se poderem testar. */

export type PauseState = {
  paused: boolean;
  pausedAt: Date | null;
  pausedByName: string;
  resumedAt: Date | null;
  /** Nome da rotina, quando o que está parado é só ela e não tudo. */
  routine?: string;
};

export const RUNNING: PauseState = { paused: false, pausedAt: null, pausedByName: "", resumedAt: null };

/**
 * Ferramentas do conector que só leem: as únicas que continuam com tudo parado.
 * Uma ferramenta nova fica parada até ser posta aqui.
 */
const READ_ONLY_TOOLS = new Set([
  "list_stores",
  "theme_search",
  "collection_translations_pending",
  "collection_import_pending",
  "collection_import_requests",
  "collection_import_report",
  "mail_folders",
  "mail_list",
  "mail_read",
  "mail_attachment",
  "mail_search",
  "case_replies_pending",
  "primeflow_order",
  "primeflow_orders",
  "primeflow_label_wait",
  "primeflow_balance",
  "primeflow_topups",
  "primeflow_products",
  "primeflow_conversation",
  "primeflow_disputes",
  "primeflow_special_requests",
  "primeflow_quote_history",
  "primeflow_collection_quotes",
  "whatsapp_messages",
  "whatsapp_image",
  "whatsapp_outbox",
  "whatsapp_mia_check_pending",
  "whatsapp_mia_rules_pending",
  "whatsapp_mia_answers",
  "whatsapp_team_pending",
  "google_ads_spend_today",
]);

export function toolRunsWhilePaused(name: string, args: Record<string, unknown>): boolean {
  // Na dúvida para: a palavra em qualquer sítio do pedido chega (fragmentos antes, comentários, nomes).
  if (name === "shopify_graphql") return !/\bmutation\b/i.test(String(args.query ?? ""));
  return READ_ONLY_TOOLS.has(name);
}

export function pauseTime(d: Date): string {
  const s = d.toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  return s.replace(", ", " às ");
}

/** Aviso que o conector devolve a quem o chama com tudo parado. */
export function pauseNotice(s: PauseState): string {
  const who = `${s.pausedByName ? ` por ${s.pausedByName}` : ""}${s.pausedAt ? ` a ${pauseTime(s.pausedAt)}` : ""}`;
  if (s.routine)
    return (
      `ROTINA PARADA: «${s.routine}»${who}, na página Automações da app. Não é uma falha de acesso. ` +
      "Só esta parte está parada e só volta quando alguém a retomar nessa página. Não faça este trabalho por outra via nem volte a tentar. " +
      "Se esta é a tarefa agendada dessa rotina, termine já. Se é outra tarefa, continue com o resto."
    );
  return (
    `AUTOMATISMOS PARADOS${s.pausedByName ? ` por ${s.pausedByName}` : ""}${s.pausedAt ? ` a ${pauseTime(s.pausedAt)}` : ""}, no botão «Parar tudo» da app. ` +
    "Nada se envia nem se altera até alguém retomar nas Definições. " +
    "Se esta é uma tarefa agendada, termine já: não leia mais nada, não grave nada por outra via e não volte a tentar."
  );
}

/** Aprovada antes de se retomar: esteve parada, por isso não sai sem se voltar a ler a encomenda. */
export function approvedBeforeResume(decidedAt: Date | null, resumedAt: Date | null | undefined): boolean {
  return Boolean(decidedAt && resumedAt && decidedAt.getTime() < resumedAt.getTime());
}
