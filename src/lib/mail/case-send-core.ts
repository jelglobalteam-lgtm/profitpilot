/**
 * Envio das respostas aprovadas aos clientes (cs_cases), sem webmail.
 *
 * Regras do ficheiro 22 («SEGURANÇA NO ENVIO» e «ANTES DE CADA ENVIO») passadas a código:
 * só sai o texto guardado no caso, só com a decisão do Emanuel, só para o cliente do caso,
 * no fio do último email dele (ou num email novo, se nunca escreveu para a caixa) e nunca duas vezes. Este ficheiro não fala com a base de dados
 * nem com a rede: recebe tudo em `SendDeps`, para se poder testar.
 */

import { parseReply, replyPlainText } from "@/lib/mail/reply-table";
import { approvedBeforeResume } from "@/lib/automation-pause-core";
import { repliesAsPaid, scanReplyPromises } from "@/lib/cost-guard-core";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";

export type TimelineEntry = {
  n?: number;
  at?: Date | string | null;
  summary?: string;
  text?: string;
  role?: string;
};

export type SendState = {
  stage: "a_enviar" | "enviado" | "falhou";
  messageId: string;
  at: Date | string;
  error?: string;
};

export type CaseAttachment = { name?: string; imageId?: unknown };

export type SendCase = {
  id: string;
  store: string;
  status: string;
  decision: string | null;
  decidedAt: Date | null;
  deletedAt?: Date | null;
  customerName: string;
  customerEmail: string;
  language: string;
  orderNumber: string;
  templateLabel: string;
  proposedReply: string;
  proposedReplyPt: string;
  timeline: TimelineEntry[];
  openedAt?: Date | null;
  lastCustomerEmailAt?: Date | null;
  compensationStatus: string | null;
  /** O texto, o cliente e a loja são os que o Emanuel aprovou na app (approval-seal.ts). */
  replySealOk?: boolean;
  /** O email espera pela devolução do caso? A escolha dele ao aprovar, que entra no selo (waitsForMoney). Sem ela, espera. */
  waitsMoney?: boolean;
  /** O Emanuel autorizou na app o custo do que este texto promete, e o texto não mudou depois. */
  promiseAuthorized?: boolean;
  cancelSecondDueAt?: Date | null;
  addressAdjusted?: { done?: boolean; customerNotifiedAt?: Date | null } | null;
  attachments: CaseAttachment[];
  sendState: SendState | null;
  /** Última vez que se retomou depois de «Parar tudo». */
  resumedAt?: Date | null;
  updatedAt?: Date | null;
  /** Envio sem aprovação (case-auto-core.ts): a base de dados tem de continuar sem decisão e sem alterações. */
  auto?: boolean;
  /** Número do template, só no envio sem aprovação. */
  autoTemplate?: number;
};

/** Verificações que só quem chama pode fazer; sem elas, o envio fica retido com o motivo. */
export const SEND_CHECKS = ["shopify", "anexo", "emails", "enviados", "nao_saiu", "endereco"] as const;
export type SendCheck = (typeof SEND_CHECKS)[number];

export const AFTER_SEND = {
  a_aguardar_cliente: { status: "a_aguardar_cliente", folder: "A aguardar cliente" },
  a_aguardar_fornecedor: { status: "a_aguardar_fornecedor", folder: "A aguardar fornecedor" },
  respondido: { status: "respondido", folder: "Respondidos" },
  disputas_e_reembolsos: { status: "respondido", folder: "Disputas e reembolsos" },
} as const;
export type AfterSend = keyof typeof AFTER_SEND;

/** Caixa, nome do remetente e nome que tem de aparecer na assinatura. A Alma Vicentina nunca envia. */
const SENDERS: Partial<Record<CsStoreKey, { mailbox: string; name: string; signature: RegExp }>> = {
  "rivasylt-it": { mailbox: "info@rivasylt.it", name: "RivaSylt", signature: /riva\s?sylt/i },
  "rivasylt-de": { mailbox: "info@rivasylt.it", name: "RivaSylt", signature: /riva\s?sylt/i },
  "essenza-vera": { mailbox: "info@essenzavera.it", name: "Essenza Vera", signature: /essenza\s+(di\s+)?vera/i },
  "marlow-and-co": { mailbox: "info@marlowandco.uk", name: "Marlow & Co", signature: /marlow\s*(&|and)\s*co/i },
  "monique-amsterdam": {
    mailbox: "info@moniqueamsterdam.nl",
    name: "Monique Amsterdam",
    signature: /monique\s+amsterdam/i,
  },
};

export function senderOf(store: string) {
  return SENDERS[store as CsStoreKey] ?? null;
}
export function storesOfMailbox(mailbox: string): string[] {
  const m = mailbox.trim().toLowerCase();
  return Object.entries(SENDERS)
    .filter(([, s]) => s!.mailbox === m)
    .map(([k]) => k);
}

const STALE_HOURS = 48;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;

const time = (d: Date | string | null | undefined) => {
  if (!d) return NaN;
  return (d instanceof Date ? d : new Date(d)).getTime();
};

const LISBON = new Intl.DateTimeFormat("pt-PT", {
  timeZone: "Europe/Lisbon",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export function fmt(d: Date | string | null | undefined) {
  const t = time(d);
  return Number.isNaN(t) ? "?" : LISBON.format(new Date(t)).replace(",", "");
}

/** Compara textos sem ligar a espaços, aspas e maiúsculas. */
export function normalizeBody(s: string): string {
  return s
    .replace(/[\u00a0\u200b]/g, " ")
    .replace(/[’‘`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const ATTACHMENT_WORDS =
  /(^|[^\p{L}])(in allegato|allegat[aieo]|im anhang|anbei|angehängt|beigefügt|bijlage|bijgevoegd|attached|attachment|enclosed)(?=$|[^\p{L}])/iu;
const SHIPPING_DATE =
  /(spedit[oaie]|partit[oa]|versendet|verschickt|verzonden|shipped|dispatched)[^.\n]{0,40}?\b(il|am|op|on)\s+(the\s+)?\d{1,2}(?=$|[^\d%€])/iu;
const FOLLOW_UP =
  /(stiamo verificando|verificheremo|stiamo controllando|wir prüfen|wir klären|we are checking|we're checking|we are looking into|we controleren|we zoeken uit)/iu;

export const isApproved = (d: string | null) => d === "aprovado" || d === "aprovado_com_edicao";
/** Estados em que uma resposta aprovada ainda está por enviar. */
export const SENDABLE_STATUSES = ["para_aprovar", "reembolso"];

const entryText = (e: TimelineEntry) => `${e.summary ?? ""}${e.text ?? ""}`.trim();

/** Entrada da rotina que escreve ou deixa uma proposta para aprovar. */
const PROPOSAL_ENTRY = /propost|reescrit|para aprovar/i;

/**
 * Depois de uma rejeição, a resposta só sai se:
 * a) a cronologia tem uma proposta nova depois da rejeição; ou
 * b) o Emanuel aprovou depois da rejeição (decidedAt posterior à entrada «Rejeitado») e a proposta que aprovou
 *    é a mais recente, isto é, nenhuma entrada de proposta foi escrita depois da aprovação (nem sem data).
 * O caso b) cobre a rotina que mantém o texto (ou o corrige sem escrever «proposta») e o Emanuel que o aprova
 * na mesma (19/12/2026). Uma rejeição posterior à aprovação continua a reter.
 */
export function rejectionBlocker(c: Pick<SendCase, "timeline" | "decidedAt">): string | null {
  let rejected = -1;
  c.timeline.forEach((e, i) => {
    if (/^Rejeitado\b/i.test(entryText(e))) rejected = i;
  });
  if (rejected < 0) return null;
  const after = c.timeline.slice(rejected + 1);
  if (after.some((e) => /propost|reescrit/i.test(entryText(e)))) return null;

  const rejectedAt = time(c.timeline[rejected].at);
  const decided = time(c.decidedAt);
  if (Number.isNaN(rejectedAt) || Number.isNaN(decided) || decided <= rejectedAt) {
    return "a última rejeição ainda não tem proposta nova na cronologia nem aprovação posterior.";
  }
  const newer = after.find((e) => PROPOSAL_ENTRY.test(entryText(e)) && !(time(e.at) <= decided));
  if (newer) {
    return `há uma proposta na cronologia (${fmt(newer.at)}) depois da aprovação de ${fmt(c.decidedAt)}: a aprovação não é da proposta mais recente.`;
  }
  return null;
}

/** Motivo para não enviar que se vê só pelo caso, ou null se pode seguir. */
export function caseBlocker(c: SendCase, now: Date, checked: ReadonlySet<string> = new Set()): string | null {
  const sender = senderOf(c.store);
  if (c.deletedAt) return "o caso foi apagado.";
  if (!sender) return `a loja «${CS_STORE_LABEL[c.store as CsStoreKey] ?? c.store}» não envia emails por aqui.`;
  if (!isApproved(c.decision)) return "não tem aprovação do Emanuel (ou a aprovação foi revertida).";
  if (!SENDABLE_STATUSES.includes(c.status)) return `está em «${c.status}»: a resposta já foi enviada ou o caso mudou.`;
  if (c.sendState?.stage === "enviado" && time(c.sendState.at) >= time(c.decidedAt)) {
    return `esta aprovação já foi enviada a ${fmt(c.sendState.at)}.`;
  }
  if (!c.decidedAt || Number.isNaN(time(c.decidedAt))) return "não tem a data da aprovação.";
  // O envio sem aprovação não tem selo: tem as suas próprias verificações (case-auto-core.ts).
  if (!c.auto && c.replySealOk !== true) {
    return "a aprovação não foi feita na app, ou o texto, o email do cliente ou a loja mudaram depois dela: ele aprova outra vez na app.";
  }
  if (!EMAIL.test(c.customerEmail.trim())) return `o email do cliente não é válido («${c.customerEmail}»).`;

  const body = c.proposedReply.trim();
  if (body.length < 20) return "não tem texto para enviar.";
  if (/NÃO APROVAR|NAO APROVAR|\[Sem resposta proposta/i.test(body)) return "o texto é um aviso da rotina e não uma resposta.";
  const marker = /\[[^\]\n]{2,}\]|\{\{[^}]*\}\}/.exec(body);
  if (marker) return `o texto tem um marcador por preencher: «${marker[0].slice(0, 60)}».`;
  if (parseReply(body).broken) return "o texto tem uma tabela que não se consegue converter: todas as linhas têm de ter o mesmo número de colunas.";
  const tail = body.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" ");
  if (!sender.signature.test(tail)) return "o texto não acaba com a assinatura da loja: pode estar cortado.";

  // Uma devolução por fazer retém o email, a não ser que o Emanuel o tenha aprovado para sair sem ela. O envio sem
  // aprovação não tem essa escolha: só sai uma proposta cujo texto não fala do dinheiro como dado.
  const open = c.compensationStatus !== null && c.compensationStatus !== "executada";
  if (c.auto ? open && (c.compensationStatus !== "proposta" || repliesAsPaid(body)) : (c.waitsMoney ?? open)) {
    if (!c.compensationStatus) return "a compensação que estava no caso quando foi aprovado já não está no caso: ele aprova outra vez na app.";
    const exit = c.compensationStatus === "em_execucao" ? "" : " Se o texto não promete o dinheiro, ele reverte a aprovação na app e aprova com «Enviar já».";
    return `a compensação está «${c.compensationStatus}»: a resposta só sai depois de executada.${exit}`;
  }
  const promises = c.promiseAuthorized ? [] : scanReplyPromises(body, c.compensationStatus);
  if (promises.length) {
    return `promete algo que nos pode custar dinheiro («${promises[0].slice(0, 160)}») e não tem o máximo autorizado pelo Emanuel para este texto: ele reverte a aprovação e aprova de novo na app, com o valor.`;
  }
  if (c.cancelSecondDueAt && time(c.cancelSecondDueAt) > now.getTime()) {
    return `a hora mínima da segunda resposta de cancelamento é ${fmt(c.cancelSecondDueAt)}.`;
  }

  const blocked = rejectionBlocker(c);
  if (blocked) return blocked;

  if (c.attachments.length) {
    const missing = c.attachments.filter((a) => !a.imageId).map((a) => a.name || "sem nome");
    if (missing.length) return `o anexo «${missing.join(", ")}» não está guardado na app.`;
  } else if (ATTACHMENT_WORDS.test(body) && !checked.has("anexo")) {
    return "o texto fala de um anexo e o caso não tem nenhum (se for um anexo do cliente, confirmar com checked «anexo»).";
  }

  const ageHours = (now.getTime() - time(c.decidedAt)) / 3_600_000;
  if (ageHours > STALE_HOURS && !checked.has("shopify")) {
    return `foi aprovada há ${Math.floor(ageHours)} h: ler a encomenda no Shopify, confirmar que o texto ainda é verdade e repetir com checked «shopify».`;
  }
  if (approvedBeforeResume(c.decidedAt, c.resumedAt) && !checked.has("shopify")) {
    return `foi aprovada antes de os automatismos terem estado parados (retomados a ${fmt(c.resumedAt)}): ler a encomenda no Shopify, confirmar que o texto ainda é verdade e repetir com checked «shopify».`;
  }
  if (SHIPPING_DATE.test(body) && !checked.has("shopify")) {
    return "o texto diz em que dia a encomenda foi expedida: confirmar no Shopify que saiu até 3 dias depois da compra e repetir com checked «shopify».";
  }
  return null;
}

export type ThreadMessage = {
  folder: string;
  uid: number;
  date: Date;
  messageId: string;
  references: string[];
  subject: string;
  /** Texto novo do email, sem a parte citada. */
  text: string;
};
export type SentMessage = {
  date: Date;
  messageId: string;
  /** Texto nosso, sem a parte citada. */
  text: string;
  subject?: string;
  references?: string[];
};
export type Thread = {
  /** Emails deste cliente na caixa, em qualquer pasta menos Enviados, Rascunhos, Lixo e Spam. */
  received: ThreadMessage[];
  /** Emails nossos para este cliente nos últimos 30 dias. */
  sent: SentMessage[];
};

/** Data do email mais recente do cliente que o caso já conhece. */
export function lastKnownEmail(c: SendCase): number {
  const dates = [
    c.openedAt,
    c.lastCustomerEmailAt,
    c.timeline[0]?.at,
    ...c.timeline.filter((e) => e.role === "cliente").map((e) => e.at),
  ]
    .map(time)
    .filter((n) => !Number.isNaN(n));
  return dates.length ? Math.max(...dates) : NaN;
}

/** Motivo para não enviar que só se vê na caixa de email. */
export function threadBlocker(c: SendCase, t: Thread, checked: ReadonlySet<string>): string | null {
  const decided = time(c.decidedAt);
  // Sem emails do cliente na caixa (nunca escreveu): sai um email novo; o endereço confere-se em sendCaseReply.
  if (t.received.length) {
    const blocked = receivedBlocker(c, t, checked, decided);
    if (blocked) return blocked;
  }
  return sentBlocker(c, t, checked, decided);
}

function receivedBlocker(c: SendCase, t: Thread, checked: ReadonlySet<string>, decided: number): string | null {
  const newer = t.received.filter((m) => m.date.getTime() > decided).sort((a, b) => a.date.getTime() - b.date.getTime());
  if (newer.length) {
    return `o cliente escreveu depois da aprovação (${fmt(newer[newer.length - 1].date)}): ler esse email e escrever nova proposta.`;
  }
  const latest = latestReceived(t);
  const known = lastKnownEmail(c);
  if (!checked.has("emails") && !Number.isNaN(known) && latest.date.getTime() > known + 10 * 60_000) {
    return `há um email do cliente de ${fmt(latest.date)} que não está no caso (${latest.folder}, uid ${latest.uid}): lê-lo e, se esta resposta o cobrir, repetir com checked «emails».`;
  }
  return null;
}

function sentBlocker(c: SendCase, t: Thread, checked: ReadonlySet<string>, decided: number): string | null {
  // Com tabela, o texto simples do email não é igual ao guardado; os emails antigos saíram com as barras.
  const mine = [c.proposedReply, replyPlainText(c.proposedReply)].map((x) => normalizeBody(x).slice(0, 400));
  const same = t.sent.find((s) => mine.some((m) => normalizeBody(s.text).startsWith(m)));
  if (same) return `este texto já saiu a ${fmt(same.date)}.`;
  const after = t.sent.filter((s) => s.date.getTime() > decided);
  if (after.length && !checked.has("enviados")) {
    return `já saiu outro email para este cliente depois da aprovação (${fmt(after[after.length - 1].date)}): lê-lo em Enviados e, se esta resposta ainda fizer falta, repetir com checked «enviados».`;
  }
  return null;
}

export function latestReceived(t: Thread): ThreadMessage {
  return [...t.received].sort((a, b) => b.date.getTime() - a.date.getTime())[0];
}

/** Email em cima do qual sai a resposta: o do cliente ou o nosso. */
export type ReplyBase = {
  date: Date;
  messageId: string;
  references: string[];
  subject: string;
  text: string;
  /** true quando a base é um email nosso (o cliente ainda não respondeu). */
  ours?: boolean;
  /** Só nos emails do cliente: pasta e uid, para a pré-visualização. */
  folder?: string;
  uid?: number;
};

const bareSubject = (s: string) =>
  s
    .replace(/^\s*((re|r|aw|antw|sv|odp|res|fw|fwd|wg|i)\s*(\[\d+\])?\s*:\s*)+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * Ficheiro 09, "Responder no mesmo fio" (decisão do Emanuel, 07/12/2026): se o último email da conversa é do
 * cliente, responde-se a esse; se é nosso e o cliente ainda não respondeu (2.ª resposta de cancelamento,
 * seguimento do "vamos verificar", confirmação de morada), responde-se em cima do nosso último email enviado.
 * Um email nosso conta como da conversa quando cita um email do cliente (References) ou tem o mesmo assunto.
 *
 * Se o cliente nunca escreveu para a caixa (aviso nosso, email do caso corrigido; 20/12/2026): segue em cima do
 * nosso último email para ele, se houver; senão devolve null e sai um email novo, sem fio.
 */
export function replyBase(t: Thread): ReplyBase | null {
  if (!t.received.length) {
    const ours = t.sent.filter((s) => s.messageId).sort((a, b) => b.date.getTime() - a.date.getTime())[0];
    if (!ours) return null;
    return {
      date: ours.date,
      messageId: ours.messageId,
      references: ours.references ?? [],
      subject: ours.subject ?? "",
      text: ours.text,
      ours: true,
    };
  }
  const latest = latestReceived(t);
  const ids = new Set(t.received.map((m) => m.messageId).filter(Boolean));
  const subject = bareSubject(latest.subject);
  const ours = t.sent
    .filter((s) => s.messageId && s.date.getTime() > latest.date.getTime())
    .filter((s) => (s.references ?? []).some((r) => ids.has(r)) || (!!subject && bareSubject(s.subject ?? "") === subject))
    .sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  if (!ours) return latest;
  return {
    date: ours.date,
    messageId: ours.messageId,
    references: ours.references ?? [],
    subject: ours.subject || latest.subject,
    text: ours.text,
    ours: true,
  };
}

export function replySubject(original: string, storeName: string): string {
  const s = original.replace(/\s+/g, " ").trim();
  if (!s) return `Re: ${storeName}`;
  return /^(re|r|aw|antw|sv|odp|res)\s*(\[\d+\])?\s*:/i.test(s) ? s : `Re: ${s}`;
}

const ORDER_WORD: Record<string, string> = { IT: "Il suo ordine", DE: "Ihre Bestellung", NL: "Uw bestelling", EN: "Your order" };

/** Assunto de um email novo (o cliente nunca escreveu): «Il suo ordine #1234 | RivaSylt». */
export function newSubject(c: Pick<SendCase, "language" | "orderNumber" | "store">): string {
  const storeName = senderOf(c.store)!.name;
  const lang = (c.language || "").slice(0, 2).toUpperCase();
  const order = /\d{3,}/.exec(c.orderNumber)?.[0];
  return order ? `${ORDER_WORD[lang] ?? ORDER_WORD.EN} #${order} | ${storeName}` : storeName;
}

/** Sempre o mesmo para a mesma aprovação: permite saber, depois de uma falha, se o email chegou a sair. */
export function messageIdFor(c: Pick<SendCase, "id" | "decidedAt" | "store">): string {
  const domain = senderOf(c.store)!.mailbox.split("@")[1];
  return `<cs-${c.id}-${time(c.decidedAt).toString(36)}@${domain}>`;
}

const QUOTE_HEAD: Record<string, (d: string, who: string) => string> = {
  IT: (d, w) => `Il ${d}, ${w} ha scritto:`,
  DE: (d, w) => `Am ${d} schrieb ${w}:`,
  NL: (d, w) => `Op ${d} schreef ${w}:`,
  EN: (d, w) => `On ${d}, ${w} wrote:`,
};
const LOCALE: Record<string, string> = { IT: "it-IT", DE: "de-DE", NL: "nl-NL", EN: "en-GB" };
const ZONE: Record<string, string> = { "marlow-and-co": "Europe/London" };

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function linkify(escaped: string) {
  return escaped.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)»]/g, (u) => `<a href="${u}">${u}</a>`);
}

const textHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 1em">${linkify(escapeHtml(p)).replace(/\n/g, "<br>")}</p>`)
    .join("");
/** Estilos em cada célula: os programas de email ignoram folhas de estilo. */
function tableHtml(t: { head: string[]; rows: string[][] }): string {
  const cell = (tag: "th" | "td", v: string, i: number) =>
    `<${tag} style="border:1px solid #ccc;padding:6px 10px;text-align:${i ? "center" : "left"}${tag === "th" ? ";background:#f5f5f5;font-weight:bold" : ""}">${escapeHtml(v)}</${tag}>`;
  const row = (tag: "th" | "td", r: string[]) => `<tr>${r.map((v, i) => cell(tag, v, i)).join("")}</tr>`;
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 1em;font-family:Arial,Helvetica,sans-serif;font-size:14px"><thead>${row("th", t.head)}</thead><tbody>${t.rows.map((r) => row("td", r)).join("")}</tbody></table>`;
}

export type Composed = {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  inReplyTo: string;
  references: string[];
};

/** `target` null: email novo, sem citação nem fio (o cliente nunca escreveu para a caixa). */
export function compose(c: SendCase, target: ReplyBase | null): Composed {
  const sender = senderOf(c.store)!;
  const lang = (c.language || "").slice(0, 2).toUpperCase();
  const key = LOCALE[lang] ? lang : "EN";
  const when = target
    ? new Intl.DateTimeFormat(LOCALE[key], {
        timeZone: ZONE[c.store] ?? "Europe/Rome",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(target.date)
    : "";
  const head = target ? QUOTE_HEAD[key](when, target.ours ? sender.name : c.customerName.trim() || c.customerEmail) : "";
  const body = replyPlainText(c.proposedReply);
  const quoted = (target?.text ?? "").trim().slice(0, 4000);
  const text = quoted ? `${body}\n\n${head}\n${quoted.split("\n").map((l) => `> ${l}`).join("\n")}` : body;
  const paragraphs = parseReply(c.proposedReply.trim())
    .blocks.map((b) => (b.type === "table" ? tableHtml(b) : textHtml(b.text)))
    .join("");
  const quote = quoted
    ? `<p style="margin:1.5em 0 .5em;color:#666">${escapeHtml(head)}</p><blockquote style="margin:0;padding-left:1em;border-left:2px solid #ccc;color:#666">${escapeHtml(quoted).replace(/\n/g, "<br>")}</blockquote>`
    : "";
  return {
    from: { name: sender.name, address: sender.mailbox },
    to: c.customerEmail.trim(),
    subject: target ? replySubject(target.subject || newSubject(c), sender.name) : newSubject(c),
    text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${paragraphs}${quote}</div>`,
    messageId: messageIdFor(c),
    inReplyTo: target?.messageId ?? "",
    references: target ? [...new Set([...target.references, target.messageId].filter(Boolean))].slice(-20) : [],
  };
}

/** `certain` = o servidor recusou antes de aceitar o email; se for false, o email pode ter saído. */
export type SmtpResult = { ok: true } | { ok: false; certain: boolean; error: string };

/** `email`: o email da encomenda no Shopify, para conferir o destinatário de um email novo. */
export type OrderCheck = { openDispute: boolean; note?: string; email?: string | null };

/** Verificações do envio sem aprovação; cada uma devolve o motivo para reter, ou null. */
export type AutoGate = {
  templateNumber: number;
  beforeMailbox(): Promise<string | null>;
  withThread(t: Thread): Promise<string | null>;
};

export interface SendDeps {
  /** Só existe para quem sabe enviar sem aprovação. Sem isto, `auto` fica sempre retido. */
  autoGate?(c: SendCase, now: Date): Promise<AutoGate>;
  loadCase(id: string): Promise<SendCase | null>;
  readThread(mailbox: string, customerEmail: string): Promise<Thread>;
  sentByMessageId(mailbox: string, messageId: string): Promise<boolean>;
  readOrder(store: string, orderNumber: string): Promise<OrderCheck | null>;
  /** Reserva o envio numa só operação; false se o caso mudou ou se outra execução já o reservou. */
  reserve(c: SendCase, messageId: string, now: Date, allowUncertain: boolean): Promise<boolean>;
  release(id: string, messageId: string, error: string, now: Date): Promise<void>;
  send(mail: Composed, attachments: CaseAttachment[], caseId: string): Promise<SmtpResult>;
  /** Grava o envio no caso (estado, cronologia e limpeza) e fecha a reserva. */
  finish(c: SendCase, messageId: string, after: AfterSend, summary: string, now: Date): Promise<void>;
  /** Cópia em Enviados, marca de respondido e pasta certa. Devolve avisos, nunca lança erro. */
  /** Há um pedido à Mia deste caso já enviado e ainda sem resposta. */
  hasOpenMiaRequest(caseId: string): Promise<boolean>;
  tidy(c: SendCase, mail: Composed | null, received: ThreadMessage[], folder: string): Promise<string[]>;
}

export type SendOutcome = { sent: boolean; preview?: boolean; message: string };

export async function sendCaseReply(
  deps: SendDeps,
  input: { caseId: string; after?: string; checked?: string[]; confirm?: boolean; auto?: boolean; now?: Date },
): Promise<SendOutcome> {
  const now = input.now ?? new Date();
  let after = (input.after || "a_aguardar_cliente") as AfterSend;
  if (!(after in AFTER_SEND)) {
    return { sent: false, message: `'after' inválido: usar ${Object.keys(AFTER_SEND).join(", ")}.` };
  }
  const loaded = await deps.loadCase(input.caseId);
  if (!loaded) return { sent: false, message: "Caso não encontrado." };
  // Sem aprovação, as confirmações de quem chama não contam: é o código que lê o Shopify e a caixa.
  const checked = new Set(input.auto ? ["shopify"] : (input.checked ?? []));
  const c: SendCase = input.auto ? { ...loaded, auto: true, decision: "aprovado", decidedAt: loaded.updatedAt ?? null } : loaded;
  const label = `${c.orderNumber || "sem encomenda"} ${c.customerName || c.customerEmail}`.trim();
  const held = (why: string): SendOutcome => ({ sent: false, message: `RETIDO ${label}: ${why}` });

  let gate: AutoGate | null = null;
  if (input.auto) {
    if (!deps.autoGate) return held("o envio sem aprovação não está disponível.");
    gate = await deps.autoGate(loaded, now);
    const why = await gate.beforeMailbox();
    if (why) return held(`fica para aprovação: ${why}`);
    c.autoTemplate = gate.templateNumber;
  }
  const blocked = caseBlocker(c, now, checked);
  if (blocked) return held(blocked);
  const sender = senderOf(c.store)!;
  const messageId = messageIdFor(c);
  // O pedido à Mia que seguiu antes desta resposta não mudou o estado (cs-mia-sent-core.ts): muda agora.
  if (after === "a_aguardar_cliente" && (await deps.hasOpenMiaRequest(c.id))) after = "a_aguardar_fornecedor";

  // Uma execução anterior parou a meio: nunca se repete às cegas.
  const uncertain = c.sendState?.stage === "a_enviar" && c.sendState.messageId === messageId;
  if (uncertain) {
    if (now.getTime() - time(c.sendState!.at) < 10 * 60_000) return held("há um envio a decorrer neste momento.");
    if (await deps.sentByMessageId(sender.mailbox, messageId)) {
      if (input.confirm !== true) return { sent: false, preview: true, message: `${label}: já saiu; falta só registar. Repetir com confirm=true.` };
      await deps.finish(c, messageId, after, `Resposta ${gate ? "automática" : "aprovada"} enviada; registada depois de uma falha (confirmada em Enviados).`, now);
      const t = await deps.readThread(sender.mailbox, c.customerEmail.trim());
      const notes = await deps.tidy(c, null, t.received, AFTER_SEND[after].folder);
      return { sent: true, message: [`REGISTADO ${label}: o email já tinha saído.`, ...notes].join(" ") };
    }
    if (!checked.has("nao_saiu")) {
      return held(
        "um envio anterior falhou a meio e não se sabe se o email saiu. Não está em Enviados. Confirmar com o Emanuel antes de repetir com checked «nao_saiu».",
      );
    }
  }

  const thread = await deps.readThread(sender.mailbox, c.customerEmail.trim());
  const blockedThread = threadBlocker(c, thread, checked);
  if (blockedThread) return held(blockedThread);
  if (gate) {
    const why = await gate.withThread(thread);
    if (why) return held(`fica para aprovação: ${why}`);
  }

  let orderNote = "";
  let orderEmail = "";
  if (c.orderNumber.trim()) {
    const order = await deps.readOrder(c.store, c.orderNumber.trim());
    if (order?.openDispute) return held("a encomenda tem uma disputa aberta no Shopify: decide o Emanuel.");
    if (order?.note) orderNote = order.note;
    orderEmail = (order?.email ?? "").trim().toLowerCase();
  }

  // O cliente nunca escreveu para esta caixa: sai um email novo, mas só para um endereço conferido.
  const firstContact = !thread.received.length;
  const to = c.customerEmail.trim().toLowerCase();
  if (firstContact && orderEmail !== to && !checked.has("endereco")) {
    const where = !c.orderNumber.trim()
      ? "o caso não tem encomenda"
      : orderEmail
        ? `a encomenda no Shopify tem outro email (${orderEmail})`
        : "não foi possível ler o email da encomenda no Shopify";
    return held(
      `${c.customerEmail} nunca escreveu para esta caixa e ${where}: confirmar que o endereço do caso está certo e repetir com checked «endereco».`,
    );
  }

  const target = replyBase(thread);
  const mail = compose(c, target);
  const dest = AFTER_SEND[after];
  if (input.confirm !== true) {
    return {
      sent: false,
      preview: true,
      message: [
        `PRÉ-VISUALIZAÇÃO (nada enviado) ${label}`,
        `De: ${mail.from.name} <${mail.from.address}> · Para: ${mail.to} · Assunto: ${mail.subject}`,
        !target
          ? "Email novo, sem fio: o cliente nunca escreveu para esta caixa"
          : target.ours
            ? `Em resposta ao nosso último email, de ${fmt(target.date)} (${firstContact ? "o cliente nunca escreveu para esta caixa" : "o cliente ainda não respondeu; ficheiro 09, mesmo fio"})`
            : `Em resposta ao email do cliente de ${fmt(target.date)} (${target.folder}, uid ${target.uid})`,
        `Depois do envio: estado «${dest.status}», email para «${dest.folder}»${c.attachments.length ? `, ${c.attachments.length} anexo(s)` : ""}`,
        orderNote,
        parseReply(c.proposedReply).blocks.some((b) => b.type === "table") ? "A tabela sai como tabela no email; aqui vê-se a versão em texto simples." : "",
        "---",
        replyPlainText(c.proposedReply),
        "---",
        "Repetir com confirm=true para enviar.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (!(await deps.reserve(c, messageId, now, uncertain))) {
    return held("o caso mudou entretanto ou outra execução já o está a enviar. Ler de novo.");
  }
  const result = await deps.send(mail, c.attachments, c.id);
  if (!result.ok) {
    if (result.certain) {
      await deps.release(c.id, messageId, result.error, now);
      return held(`o servidor de email recusou o envio (${result.error}). Nada saiu; pode repetir-se.`);
    }
    return held(
      `a ligação falhou durante o envio (${result.error}) e o email pode ter saído. Não repetir: a execução seguinte confirma em Enviados.`,
    );
  }

  const what = gate ? `Resposta enviada automaticamente, sem aprovação (template #${gate.templateNumber})` : "Resposta aprovada enviada pela ligação de email";
  const summary = `${what}${c.attachments.length ? ` com ${c.attachments.length} anexo(s)` : ""}, ${target ? "no mesmo fio" : "num email novo (o cliente nunca tinha escrito)"}${firstContact ? "" : `; email para ${dest.folder}`}.`;
  await deps.finish(c, messageId, after, summary, now);
  const notes = await deps.tidy(c, mail, thread.received, dest.folder);
  if (FOLLOW_UP.test(c.proposedReply)) notes.push("O texto diz que estamos a verificar: gravar followUp.dueAt (ficheiro 22, 3e).");
  return { sent: true, message: [`ENVIADO ${label} para ${mail.to}. Estado «${dest.status}».`, orderNote, ...notes].filter(Boolean).join(" ") };
}
