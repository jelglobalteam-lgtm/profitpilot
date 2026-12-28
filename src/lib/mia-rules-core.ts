/**
 * Cada mensagem nova da Mia compara-se com as nossas regras (23/12/2026), para uma resposta que muda uma regra não ficar
 * tratada como sendo só de um caso. Quem compara é o Claude; aqui só se conta o que falta
 * comparar, para que uma mensagem por ler nunca passe em silêncio. Funções puras; os dados leem-se em mia-rules.ts.
 */

const HOUR = 3_600_000;
const STEP = HOUR / 4;
/** Horas de Lisboa em que há quem compare: a primeira e a última leitura da conversa são às 8:05 e às 22:05. */
const DAY = { from: 8, to: 22 };
/**
 * Uma mensagem por comparar há mais do que isto, contado nessas horas, é uma falha e segura o que está para seguir para a Mia.
 * As leituras têm até 4 horas entre si (10:05, 14:05, 18:05, 22:05): a quinta é para a leitura acabar.
 */
export const RULES_LATE_MS = 5 * HOUR;
/** O travão nunca prende uma mensagem aprovada mais do que isto: se ninguém comparar, ela segue e a falha continua no controlo. */
export const RULES_HOLD_MS = 2 * HOUR;
/** As mensagens escritas e recebidas antes foram comparadas à mão, uma a uma, a 23/12/2026. */
export const RULES_FROM = new Date("2026-12-23T14:00:00Z");

export const RULES_WAIT = "Espera que se compare o que a Mia escreveu com as nossas regras. Segue, no máximo, 2 horas depois de aprovada. Não precisa de fazer nada.";

export const RULE_KINDS = ["regra", "caso", "nada"] as const;
export const RULE_RESULTS = ["igual", "completa", "contradiz"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export type RuleResult = (typeof RULE_RESULTS)[number];

/** Mensagem do lado do fornecedor no grupo. seenAt: quando a app a recebeu. */
export type MiaMessage = { msgId: string; at: Date; seenAt: Date | null; kind: string; text: string; file?: string; docStatus?: string };

/** As que ainda ninguém comparou, da mais antiga para a mais recente. Contam-se pelo id, nunca pela hora. */
export function uncheckedMessages(messages: MiaMessage[], done: Iterable<string>): MiaMessage[] {
  const seen = new Set(done);
  return messages.filter((m) => !seen.has(m.msgId)).sort((a, b) => a.at.getTime() - b.at.getTime());
}

const lisbonHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", hourCycle: "h23" });
const inDay = (t: number) => {
  const h = Number(lisbonHour.format(t));
  return h >= DAY.from && h < DAY.to;
};

/** Já passou o prazo, sem contar a noite? Conta-se em quartos de hora e pára assim que passa. */
function overdue(from: number, now: number): boolean {
  let counted = 0;
  for (let t = from; t < now && counted <= RULES_LATE_MS; t += STEP) if (inDay(t)) counted += Math.min(STEP, now - t);
  return counted > RULES_LATE_MS;
}

/** Atrasadas: contam a partir da hora em que a app as recebeu, porque a ponte pode ter estado parada. */
export function lateMessages(unchecked: MiaMessage[], now: Date): MiaMessage[] {
  return unchecked.filter((m) => overdue((m.seenAt ?? m.at).getTime(), now.getTime()));
}

/**
 * Segura os envios à Mia? Só depois de a comparação ter começado a ser gravada na app: antes disso ninguém a podia soltar.
 */
export function holdsSends(late: MiaMessage[], started: boolean): boolean {
  return started && late.length > 0;
}

/** Com o travão ligado, esta mensagem ainda espera? Conta desde a aprovação. */
export function waitsForRules(approvedAt: Date | null | undefined, now: Date): boolean {
  return Boolean(approvedAt) && now.getTime() - approvedAt!.getTime() < RULES_HOLD_MS;
}

/**
 * As aprovadas que só esperam pela comparação com as regras. As que já esperam por ser revistas (mia-asked.ts) ficam de fora:
 * essa espera não tem prazo, e dizer-lhes que seguem em 2 horas não era verdade. As duas correm ao mesmo tempo e não se somam.
 */
export function onlyWaitForRules<T extends { key: string; approvedAt?: Date | null }>(approved: T[], reviewing: ReadonlySet<string>, now: Date): T[] {
  return approved.filter((o) => !reviewing.has(o.key) && waitsForRules(o.approvedAt, now));
}

export type RuleVerdict = { msgId: string; kind: string; compared?: string; ours?: string; source?: string };
export type RuleRecord = { kind: RuleKind; compared: RuleResult | ""; ours: string; source: string };

/** Uma "regra" só fica gravada com o resultado da comparação e a nossa frase: dizer que se leu não chega. */
export function checkVerdict(v: RuleVerdict): { ok: true; record: RuleRecord } | { ok: false; error: string } {
  const kind = RULE_KINDS.find((k) => k === v.kind);
  if (!kind) return { ok: false, error: `'classe' tem de ser ${RULE_KINDS.join(", ")}.` };
  const ours = String(v.ours ?? "").trim().slice(0, 1000);
  const source = String(v.source ?? "").trim().slice(0, 200);
  if (kind !== "regra") {
    if (v.compared) return { ok: false, error: "'comparacao' só se usa com a classe 'regra'. Se a mensagem traz uma regra, a classe é 'regra', mesmo que também resolva um caso." };
    return { ok: true, record: { kind, compared: "", ours: "", source: "" } };
  }
  const compared = RULE_RESULTS.find((r) => r === v.compared);
  if (!compared) return { ok: false, error: `Uma 'regra' precisa de 'comparacao': ${RULE_RESULTS.join(", ")}.` };
  if (compared !== "completa" && (!ours || !source)) return { ok: false, error: "Faltam 'nossa_frase' e 'onde': a nossa regra, palavra por palavra, e o ficheiro onde está." };
  return { ok: true, record: { kind, compared, ours, source } };
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();

/** Termos que servem para procurar; sem nenhum, a procura não se faz, para um "0" nunca parecer "ela não respondeu". */
export const searchTerms = (terms: string[]): string[] => terms.map(plain).filter((t) => t.length > 1);

export type Answer = { at: Date; text: string };

/**
 * O que a Mia já escreveu sobre um tema, da mais recente para a mais antiga. Chega um dos termos, e quem tiver mais termos não
 * passa à frente: em duas respostas contrárias vale a última. A mesma mensagem guardada pelas duas vias conta uma vez.
 */
export function answersAbout(messages: Answer[], terms: string[], limit: number): { total: number; found: Answer[] } {
  const wanted = searchTerms(terms);
  if (!wanted.length) return { total: 0, found: [] };
  const out: Answer[] = [];
  const seen = new Set<string>();
  for (const m of [...messages].sort((a, b) => b.at.getTime() - a.at.getTime())) {
    const t = plain(m.text);
    if (!wanted.some((w) => t.includes(w))) continue;
    const key = `${Math.floor(m.at.getTime() / 60_000)}|${t}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return { total: out.length, found: out.slice(0, limit) };
}
