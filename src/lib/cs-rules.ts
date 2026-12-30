import { answeredByLaura, heldByLaura } from "@/lib/cs-laura";
import { groupOf, isPending } from "@/lib/cs-case-groups";
import { shortText } from "@/lib/cs-pending-items";
import type { CsCaseView, CsMiaMessageView } from "@/lib/cs-types";

/**
 * Prazos e alertas do Atendimento (revisto a 22/12/2026).
 * O separador contava 191 alertas, quase todos pela idade do caso: mandava "reembolsar agora" encomendas já entregues e
 * casos em que só faltava o cliente responder. Regras de agora:
 * - um reembolso nunca é pedido por contagem de dias: é uma decisão do Emanuel, num caso;
 * - o que já espera por ele em «Casos» ou na página WhatsApp não se repete aqui;
 * - o que é trabalho das rotinas mostra-se à parte e não entra no contador;
 * - um caso à espera do cliente, com a última palavra nossa e nada prometido, não é um alerta.
 */
export const CS_RULES = {
  /** Resposta ao cliente: meta ideal e limite (horas). */
  respostaIdealH: 4,
  respostaLimiteH: 6,
  /** Resposta aprovada, rejeitada ou sem proposta há mais de N horas: a rotina está atrasada. */
  rotinaH: 24,
  /** Email do cliente sem resposta nem proposta há mais de N horas. */
  semRespostaH: 24,
  /** Dissemos ao cliente que voltávamos a escrever e passaram N horas. */
  promessaH: 48,
  /** Pedido à Mia sem resposta, ou caso à espera dela sem nenhum pedido em aberto. */
  miaH: 48,
  /** Silêncio (dos dois lados) ao fim do qual a rotina arquiva o caso, se nada estiver pendente do nosso lado. */
  arquivarDias: 10,
} as const;

/** Fases da encomenda (dias) para referencia e para o texto das regras. */
export const CS_PHASES: { fase: string; prazo: string; acao: string }[] = [
  {
    fase: "Confirmação",
    prazo: "Imediata",
    acao: "Email automático da loja. Os cancelamentos não se aceitam: o cliente pode devolver em 30 dias depois de receber.",
  },
  {
    fase: "Processamento pelo fornecedor",
    prazo: "1 a 5 dias",
    acao: "Sem tracking ao fim de 3 dias: pedir à Mia. Mais de 7 dias: abrir caso. Alteração de morada, cor ou variante só antes de processar.",
  },
  {
    fase: "Tracking criado",
    prazo: "Info received 1 dia normal; 2 a 3 dias já é problema",
    acao: "Sem movimento 5 dias: pedir à Mia nova cotação ou comprovativo de envio.",
  },
  {
    fase: "Trânsito e entrega",
    prazo: "7 a 15 dias no total (5 a 10 dias úteis em trânsito)",
    acao: "Se em trânsito, o cliente fala com a transportadora para alterar morada. Entregue sem queixa: enviar prova de entrega.",
  },
  {
    fase: "Reembolso",
    prazo: "Sem prazo automático",
    acao: "Decide sempre o Emanuel, caso a caso. Nunca por contagem de dias.",
  },
  {
    fase: "Disputa PayPal e chargeback",
    prazo: "Inquérito: no mesmo dia. Reclamação: cerca de 21 dias. Chargeback: 30 dias. Appeal: cerca de 10 dias após fechar",
    acao: "Escalar ao Emanuel no mesmo dia. Pedir à Mia comprovativo de entrega. Nunca reembolsar pelo dashboard durante uma disputa.",
  },
];

/** De quem é o próximo passo. Só os do Emanuel contam no separador. */
export type CsAlertOwner = "emanuel" | "rotina";

export type CsAlertKind = "pergunta" | "promessa" | "sem_resposta" | "rotina_atrasada" | "mia" | "arquivar";

export type CsAlert = {
  id: string;
  owner: CsAlertOwner;
  kind: CsAlertKind;
  caseId: string | null;
  title: string;
  detail: string;
  /** Desde quando está assim (ISO). */
  since: string;
};

export type CsAlertSummary = {
  /** Decisões do Emanuel que não aparecem em «Casos». */
  yours: CsAlert[];
  /** Trabalho das rotinas fora de prazo. */
  routines: CsAlert[];
  /** Casos em que respondemos e só falta o cliente escrever (não são alertas). */
  waitingCustomer: number;
};

const H = 3_600_000;
const orderNums = (s: string) => [...s.matchAll(/#\s?(\d{3,6})\b/g)].map((x) => x[1]);
/** Email do cliente que a rotina arrumou sem resposta por não pedir nada (regra R6). */
const NO_REPLY_NEEDED = /\bR6\b|cortesia|sem pergunta/i;

const caseLabel = (c: CsCaseView) =>
  [c.orderNumber && (c.orderNumber.startsWith("#") ? c.orderNumber : `#${c.orderNumber}`), c.customerName || c.customerEmail]
    .filter(Boolean)
    .join(" ") || "Caso sem encomenda";

function lastEmailNeedsNoReply(c: CsCaseView): boolean {
  const received = c.timeline.filter((t) => t.at && NO_REPLY_NEEDED.test(t.summary));
  const last = Date.parse(c.lastCustomerAt);
  return received.some((t) => Date.parse(t.at as string) >= last - H);
}

export function computeCsAlerts(cases: CsCaseView[], mia: CsMiaMessageView[], now: number = Date.now()): CsAlertSummary {
  const R = CS_RULES;
  const yours: CsAlert[] = [];
  const routines: CsAlert[] = [];
  let waitingCustomer = 0;

  const openMia = mia.filter((m) => m.status !== "respondida");
  const askedCases = new Set(openMia.map((m) => m.caseId).filter(Boolean));
  const askedOrders = new Set(openMia.flatMap((m) => orderNums(`${m.textEn} ${m.textPt}`)));

  for (const c of cases) {
    if (c.status === "respondido" || c.status === "resolvido" || isPending(c)) continue;
    const hours = (iso: string) => (now - Date.parse(iso)) / H;
    const add = (owner: CsAlertOwner, kind: CsAlertKind, detail: string, since: string) =>
      (owner === "emanuel" ? yours : routines).push({ id: `${c.id}:${kind}`, owner, kind, caseId: c.id, title: caseLabel(c), detail, since });

    // À espera da Laura: tem lista própria. Se ela já respondeu na app, falta a rotina escrever o email.
    if (heldByLaura(c)) continue;
    if (answeredByLaura(c)) {
      if (hours(c.updatedAt) > R.rotinaH) add("rotina", "rotina_atrasada", "A Laura já respondeu e falta a proposta de resposta.", c.updatedAt);
      continue;
    }
    if (c.status !== "a_aguardar_cliente" && c.status !== "a_aguardar_fornecedor") {
      const g = groupOf(c);
      if (g === "conferir" && c.miaNews) {
        if (hours(c.miaNews.readAt ?? c.miaNews.at) > R.rotinaH) add("rotina", "rotina_atrasada", "A Mia escreveu sobre a encomenda e falta conferir a resposta proposta.", c.miaNews.readAt ?? c.miaNews.at);
        continue;
      }
      if (hours(c.updatedAt) <= R.rotinaH) continue;
      const what = g === "aprovado" ? "A resposta aprovada ainda não saiu." : g === "rejeitado" ? "A proposta rejeitada ainda não foi reescrita." : "Falta a proposta de resposta.";
      add("rotina", "rotina_atrasada", what, c.updatedAt);
      continue;
    }

    const lastSent = c.lastSentAt ? Date.parse(c.lastSentAt) : -Infinity;
    const customerLast = c.customerWrote && Date.parse(c.lastCustomerAt) > lastSent && !lastEmailNeedsNoReply(c);
    const lastWord = new Date(Math.max(lastSent, Date.parse(c.lastCustomerAt))).toISOString();
    const orders = orderNums(c.orderNumber.startsWith("#") ? c.orderNumber : `#${c.orderNumber}`);
    const asked = askedCases.has(c.id) || orders.some((n) => askedOrders.has(n));

    if (c.decisionQuestion.trim()) {
      add("emanuel", "pergunta", shortText(c.decisionQuestion, 260), c.updatedAt);
    } else if (customerLast && hours(c.lastCustomerAt) > R.semRespostaH) {
      add("rotina", "sem_resposta", "O último email é do cliente e ainda não teve resposta.", c.lastCustomerAt);
    } else if (c.promisedNews && c.lastSentAt && hours(c.lastSentAt) > R.promessaH) {
      add("rotina", "promessa", c.promisedNews, c.lastSentAt);
    } else if (c.status === "a_aguardar_fornecedor" && !asked && hours(c.updatedAt) > R.miaH) {
      add("rotina", "mia", "Está à espera da Mia, mas não há nenhum pedido em aberto.", c.updatedAt);
    } else if (c.status === "a_aguardar_cliente" && hours(lastWord) >= R.arquivarDias * 24) {
      add("rotina", "arquivar", "Sem mensagens de nenhum dos lados: falta arquivar.", lastWord);
    } else if (c.status === "a_aguardar_cliente") {
      waitingCustomer += 1;
    }
  }

  // Os rascunhos e os lembretes aprovam-se na página WhatsApp; aqui só o que já seguiu e continua sem resposta.
  for (const m of mia) {
    if (m.status !== "enviada" || (now - Date.parse(m.updatedAt)) / H <= R.miaH) continue;
    const nums = orderNums(m.textEn || m.textPt);
    routines.push({
      id: `${m.id}:mia`,
      owner: "rotina",
      kind: "mia",
      caseId: null,
      title: nums.length ? `Mia: ${nums.slice(0, 3).map((n) => `#${n}`).join(", ")}${nums.length > 3 ? "…" : ""}` : "Mia",
      detail: `Sem resposta ao pedido: ${shortText(m.textPt || m.textEn, 110)}`,
      since: m.updatedAt,
    });
  }

  const oldestFirst = (a: CsAlert, b: CsAlert) => a.since.localeCompare(b.since);
  return { yours: yours.sort(oldestFirst), routines: routines.sort(oldestFirst), waitingCustomer };
}
