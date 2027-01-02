import type { TemplateAutoState } from "@/lib/cs-auto-templates";
import type { TrialView } from "@/lib/cs-auto-trial-core";
import type { CompensationView } from "@/lib/cs-compensation";
import type { Outreach } from "@/lib/cs-outreach";
import type { PhotoCheck } from "@/lib/photo-check-core";
export const CS_STORES = ["rivasylt-de", "rivasylt-it", "essenza-vera", "monique-amsterdam", "marlow-and-co", "alma-vicentina"] as const;
export type CsStoreKey = (typeof CS_STORES)[number];

export const CS_STORE_LABEL: Record<CsStoreKey, string> = {
  "rivasylt-de": "RivaSylt DE",
  "rivasylt-it": "RivaSylt IT",
  "essenza-vera": "Essenza Vera",
  "monique-amsterdam": "Monique Amsterdam",
  "marlow-and-co": "Marlow & Co",
  "alma-vicentina": "Alma Vicentina",
};

export const CS_STATUSES = [
  "para_aprovar",
  "reembolso",
  "escalar",
  "a_aguardar_cliente",
  "a_aguardar_fornecedor",
  "respondido",
  "resolvido",
] as const;
export type CsStatus = (typeof CS_STATUSES)[number];

export const CS_STATUS_LABEL: Record<CsStatus, string> = {
  para_aprovar: "Para aprovar",
  reembolso: "Reembolsos",
  escalar: "Precisa de decisão",
  a_aguardar_cliente: "A aguardar cliente",
  a_aguardar_fornecedor: "A aguardar fornecedor",
  respondido: "Respondidos",
  resolvido: "Resolvidos",
};

export const CS_CLASSES = ["verde", "amarelo", "vermelho"] as const;
export type CsClass = (typeof CS_CLASSES)[number];

export const CS_ISSUE_TYPES = [
  "estado_encomenda",
  "qualidade",
  "rastreio",
  "cancelamento",
  "devolucao",
  "troca_tamanho",
  "alteracao_morada",
  "reembolso",
  "disputa",
  "gdpr",
  "outro",
] as const;
export type CsIssueType = (typeof CS_ISSUE_TYPES)[number];

export const CS_ISSUE_LABEL: Record<CsIssueType, string> = {
  estado_encomenda: "Estado da encomenda",
  qualidade: "Qualidade",
  rastreio: "Rastreio",
  cancelamento: "Cancelamento",
  devolucao: "Devolução",
  troca_tamanho: "Troca de tamanho",
  alteracao_morada: "Alteração de morada",
  reembolso: "Reembolso",
  disputa: "Disputa / chargeback",
  gdpr: "GDPR / Dados pessoais",
  outro: "Outro",
};

export const CS_DECISIONS = [
  "aprovado",
  "aprovado_com_edicao",
  "rejeitado",
  "escalado",
  /** Não se responde ao cliente: a rotina arruma o email e o caso fica resolvido. */
  "nao_responder",
] as const;
export type CsDecision = (typeof CS_DECISIONS)[number];

export const CS_DECISION_LABEL: Record<CsDecision, string> = {
  aprovado: "aprovado",
  aprovado_com_edicao: "aprovado com edição",
  rejeitado: "rejeitado",
  escalado: "escalado",
  nao_responder: "não responder",
};

/** Idade do caso em dias → cor (1-3 verde, 3-5 amarelo, >7 vermelho; 5-7 laranja/âmbar). */
/** "há menos de 1 h", "há 5 h", "há 3 d". */
export function sinceLabel(hours: number): string {
  if (hours < 1) return "há menos de 1 h";
  if (hours < 24) return `há ${Math.floor(hours)} h`;
  return `há ${Math.floor(hours / 24)} d`;
}

/** Dias desde o último email do cliente, por palavras: igual no ecrã Casos e no lembrete do WhatsApp. */
export function ageLabel(days: number): string {
  return days === 0 ? "hoje" : days === 1 ? "há 1 dia" : `há ${days} dias`;
}

export function ageTone(days: number): "verde" | "amarelo" | "vermelho" {
  if (days <= 3) return "verde";
  if (days <= 7) return "amarelo";
  return "vermelho";
}

export type CsTimelineEntry = {
  n: number;
  at: string | null;
  summary: string;
  role: "cliente" | "nos" | "";
  emailOriginal: string;
  emailPt: string;
};

export type CsCaseView = {
  id: string;
  store: CsStoreKey;
  status: CsStatus;
  classification: CsClass;
  issueType: CsIssueType;
  customerName: string;
  customerEmail: string;
  language: string;
  orderNumber: string;
  items: string;
  complaintReason: string;
  orderValue: string;
  trackingStatus: string;
  timeline: CsTimelineEntry[];
  /** Entradas da cronologia, também quando ela não veio (lite). */
  timelineCount: number;
  /** Hora da última entrada do cliente na cronologia. */
  lastInAt: string | null;
  /** Último email do cliente arrumado sem resposta por não pedir nada (regra R6). */
  noReplyAt: string | null;
  offered: string;
  requests: string;
  /** Na lista, os casos à espera de terceiros ou fechados vêm sem a cronologia, os emails e a resposta: lê-se ao abrir o caso ou ao procurar (cs-case-lite.ts). */
  lite?: boolean;
  lastCustomerEmailOriginal: string;
  lastCustomerEmailPt: string;
  /** Resumo do email mais recente do cliente quando a rotina não guardou o texto e os campos são de um email anterior ("" se não). */
  lastCustomerEmailNewerSummary: string;
  /** Hora gravada pela rotina para o email dos campos lastCustomerEmail* (null se não gravou). */
  lastCustomerEmailAt: string | null;
  templateId: string;
  templateLabel: string;
  proposedReply: string;
  proposedReplyPt: string;
  managerNote: string;
  decisionQuestion: string;
  /** A Mia escreveu sobre a encomenda depois de a pergunta (ou a resposta proposta) ser escrita e conferida. */
  miaNews?: { at: string; /** Desde quando há mensagens dela por conferir. */ readAt?: string; from: string; text: string } | null;
  decision: CsDecision | null;
  decidedAt?: string | null;
  /** A encomenda foi escalada pelo Emanuel (cs-escalation.ts). `undecided`: foi neste caso e ele ainda não decidiu. */
  escalated?: { at: string; note: string; undecided: boolean; /** A rejeição que ficou por baixo, se rejeitou e depois escalou. */ rejected?: { at: string | null; note: string } | null } | null;
  compensation: CompensationView | null;
  pfDispute: { status: string; openedAt: string | null; /** "" quando não se sabe o que se pediu. */ solution: "" | "reembolso" | "reenviar"; supplierReply: string; inOurInterest: boolean | null } | null;
  /** Resposta à comparação das fotografias do cliente com as do site; null enquanto não a deu. */
  photoCheck: PhotoCheck | null;
  addressAdjusted: { done: boolean; at: string | null; orderName: string; address: string; customerNotifiedAt: string | null } | null;
  images: { id: string; name: string }[];
  /** Anexos que seguem com a resposta (imagem ou PDF guardados na app). */
  attachments: { id: string; name: string; contentType: string; size: number }[];
  photosLink: { url: string; count: number } | null;
  /** Quando a rotina arrumou o email de um caso marcado "não responder" (null enquanto não o fez). */
  emailFiledAt: string | null;
  ageDays: number;
  /** Último email enviado ao cliente (lido da cronologia) e horas desde então; null se ainda não enviámos nada. */
  lastSentAt: string | null;
  lastSentHours: number | null;
  /** Último email recebido do cliente (campo da rotina ou cronologia; na falta, a abertura do caso). */
  lastCustomerAt: string;
  /** Há um email do cliente registado (sem isso, lastCustomerAt é só a data de abertura do caso). */
  customerWrote: boolean;
  /** Porque escrevemos sem o cliente ter escrito nada de novo (null quando a proposta responde a um email dele). */
  outreach: Outreach | null;
  /** Dissemos ao cliente que voltávamos a escrever e ainda não o fizemos: o que falta saber (null se nada está prometido). */
  promisedNews: string | null;
  /** Casos de morada com erro: primeiro aviso enviado por nós e fim do prazo de 3 dias. */
  addressNotice: { sentAt: string; deadline: string } | null;
  /** Ameaça de chargeback ou de contestar o pagamento no banco ou no PayPal (sinal de perigo, distinto do vermelho). */
  threat: { at: string; text: string } | null;
  openedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type CsTemplateView = {
  id: string;
  number: number;
  store: CsStoreKey | "all";
  language: string;
  label: string;
  classification: CsClass;
  body: string;
  autoSend: boolean;
  approvedClean: number;
  approvedEdited: number;
  alwaysManual: boolean;
  /** Se sai mesmo sem aprovação e, se não, porquê (cs-auto-templates.ts). */
  autoState: TemplateAutoState;
  /** Ensaio do envio automático; null enquanto não há decisões registadas. */
  trial: TrialView | null;
};

export type CsMiaMessageView = {
  id: string;
  direction: "pergunta" | "pedido";
  status: "rascunho" | "enviada" | "respondida";
  caseId: string | null;
  textPt: string;
  textEn: string;
  reply: string;
  followUp: string;
  /** Vezes que o pedido seguiu para a Mia (o 1.º envio e os lembretes). Pedidos anteriores a 19/12/2026 começam em 0. */
  sentCount: number;
  reviewed: boolean;
  /** false: a resposta foi ligada pelo número da encomenda e ainda ninguém leu se responde mesmo. */
  replyReviewed: boolean | null;
  createdAt: string;
  updatedAt: string;
};

/** Ações rápidas num caso (atalho de teclado entre parênteses na interface). */
export const CS_QUICK_ACTIONS = [
  { key: "imagens", label: "Pediu imagens", shortcut: "A", status: "a_aguardar_cliente" },
  { key: "desconto", label: "Ofereceu desconto", shortcut: "O", status: "a_aguardar_cliente" },
  { key: "estado", label: "Informou estado", shortcut: "I", status: "respondido" },
  { key: "morada", label: "Enviou morada de devolução", shortcut: "S", status: "a_aguardar_cliente" },
  { key: "recusou", label: "Recusou", shortcut: "D", status: "respondido" },
  { key: "reembolsou", label: "Reembolsou", shortcut: "F", status: "resolvido" },
] as const;
export type CsQuickActionKey = (typeof CS_QUICK_ACTIONS)[number]["key"];
