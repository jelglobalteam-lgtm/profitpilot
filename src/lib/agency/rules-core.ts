import { STATE_INFO, type AgencyState } from "@/lib/agency/states";

/**
 * Regras da Agência: subir, cortar, pausar e retomar campanhas. Contas puras, sempre com o mesmo resultado para os
 * mesmos números. Os dias são os da conta Google e só contam dias já terminados.
 */
export const RULES = {
  /** Dias completos antes da primeira decisão, e janela em que se mede o ROAS. */
  windowDays: 3,
  /** Vendas na janela para se poder subir: uma venda só não chega. */
  minSalesToRaise: 2,
  raiseFactor: 1.3,
  /** O ROAS da campanha tem de estar 15% acima do mínimo da loja. */
  raiseMargin: 1.15,
  /** Dias entre mudanças da mesma campanha. */
  daysBetweenChanges: 2,
  /** Abaixo disto do mínimo corta-se; entre isto e o mínimo espera-se. */
  cutBelow: 0.9,
  firstCut: 0.8,
  /** Corte seguinte, se a campanha continuar mal depois do primeiro. */
  nextCut: 0.7,
  repeatedCutDays: 7,
  pauseFromDay: 5,
  pauseWindowDays: 7,
  /** Quantas vezes o orçamento inicial tem de estar gasto antes de se desistir. */
  pauseSpendTimes: 4,
  pauseBelow: 0.5,
  /** O Google não aceita menos do que isto por dia em Demand Gen (5 USD). */
  minDailyBudget: 5,
} as const;

export type AgencyDay = { dateKey: string; spend: number; conversions: number; value: number };

export type AgencyCampaign = {
  id: string;
  name: string;
  status: "ENABLED" | "PAUSED";
  /** null = o Google não o disse. */
  budget: number | null;
  /** Orçamento usado por mais do que uma campanha: nunca se mexe. */
  sharedBudget: boolean;
  days: AgencyDay[];
  /** Última mudança de orçamento vista, venha de quem vier. */
  lastChange: { dateKey: string; kind: "raise" | "cut" | "seen" } | null;
  /** Pausada pela Agência por causa do estado da loja. */
  pausedByState: boolean;
};

export type AgencyRulesInput = {
  state: AgencyState;
  suspended: boolean;
  /** Dia de hoje na conta Google. */
  today: string;
  breakeven: number | null;
  startBudget: number;
  campaignCap: number | null;
  storeCap: number | null;
  campaigns: AgencyCampaign[];
};

export type AgencyAction = "raise" | "cut" | "pause" | "resume" | "hold";

export type AgencyNumbers = {
  /** Dias desde o primeiro gasto. */
  ageDays: number;
  spend3: number;
  sales3: number;
  roas3: number | null;
  spend7: number;
  roas7: number | null;
};

export type AgencyVerdict = {
  campaignId: string;
  campaignName: string;
  action: AgencyAction;
  before: number | null;
  after: number | null;
  /** Pausa pedida pelo estado da loja, e não pelos números. */
  byState: boolean;
  reason: string;
  numbers: AgencyNumbers;
};

const DAY = 86_400_000;
const at = (k: string) => Date.parse(`${k}T12:00:00Z`);
export const daysApart = (later: string, earlier: string) => Math.round((at(later) - at(earlier)) / DAY);
export const shiftDay = (k: string, days: number) => new Date(at(k) + days * DAY).toISOString().slice(0, 10);
export const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const x = (n: number) => `${n.toFixed(2).replace(".", ",")}x`;

/** Soma os `count` dias terminados antes de hoje. Um dia sem linha conta como zero. */
export function closedWindow(days: AgencyDay[], today: string, count: number) {
  const from = shiftDay(today, -count);
  let spend = 0;
  let sales = 0;
  let value = 0;
  for (const d of days) {
    if (d.dateKey < from || d.dateKey >= today) continue;
    spend += d.spend;
    sales += d.conversions;
    value += d.value;
  }
  return { spend, sales, value, roas: spend > 0 ? value / spend : null };
}

export function campaignNumbers(days: AgencyDay[], today: string): AgencyNumbers {
  const first = days.filter((d) => d.spend > 0 && d.dateKey < today).reduce<string | null>((m, d) => (!m || d.dateKey < m ? d.dateKey : m), null);
  const w3 = closedWindow(days, today, RULES.windowDays);
  const w7 = closedWindow(days, today, RULES.pauseWindowDays);
  return {
    ageDays: first ? daysApart(today, first) : 0,
    spend3: cents(w3.spend),
    sales3: w3.sales,
    roas3: w3.roas,
    spend7: cents(w7.spend),
    roas7: w7.roas,
  };
}

/** O orçamento seguinte de uma subida ou de um corte, ao cêntimo. */
export const nextBudget = (budget: number, factor: number) => cents(budget * factor);

function judge(c: AgencyCampaign, input: AgencyRulesInput, accountRoas: number | null): AgencyVerdict {
  const n = campaignNumbers(c.days, input.today);
  const out = (action: AgencyAction, reason: string, after: number | null = c.budget, byState = false): AgencyVerdict => ({
    campaignId: c.id,
    campaignName: c.name,
    action,
    before: c.budget,
    after,
    byState,
    reason,
    numbers: n,
  });
  const info = STATE_INFO[input.state];

  if (c.status === "PAUSED") {
    if (c.pausedByState && info.judge) return out("resume", `A loja voltou a ${info.label}. Esta campanha tinha sido pausada pelo estado da loja.`);
    return out("hold", "Está pausada.");
  }
  if (info.stopAll) return out("pause", `A loja está em ${info.label}.`, c.budget, true);
  if (!info.judge) return out("hold", `A loja está em ${info.label}: não se decide nada.`);
  if (!input.breakeven || input.breakeven <= 0) return out("hold", "Falta definir o ROAS mínimo da loja.");
  if (n.ageDays < RULES.windowDays) return out("hold", n.ageDays ? `Em teste: ${n.ageDays} de ${RULES.windowDays} dias completos.` : "Ainda não gastou.");

  const min = input.breakeven;
  if (
    n.ageDays >= RULES.pauseFromDay &&
    n.spend7 >= input.startBudget * RULES.pauseSpendTimes &&
    (n.roas7 ?? 0) < min * RULES.pauseBelow
  )
    return out("pause", `ROAS de ${x(n.roas7 ?? 0)} em 7 dias, menos de metade do mínimo de ${x(min)}.`);

  if (n.spend3 < Math.min(input.startBudget, c.budget ?? input.startBudget)) return out("hold", "Gastou pouco nos últimos 3 dias: não dá para decidir.");
  if (c.sharedBudget) return out("hold", "O orçamento é partilhado com outra campanha: não se mexe por aqui.");
  if (c.budget === null) return out("hold", "O Google não disse o orçamento desta campanha.");

  const roas = n.roas3 ?? 0;
  const since = c.lastChange ? daysApart(input.today, c.lastChange.dateKey) : Infinity;

  if (roas < min * RULES.cutBelow) {
    const cutBefore = c.lastChange?.kind === "cut";
    if (cutBefore && since < RULES.daysBetweenChanges) return out("hold", "Foi cortada há menos de 2 dias: espera-se pelo resultado.");
    const factor = cutBefore && since <= RULES.repeatedCutDays ? RULES.nextCut : RULES.firstCut;
    const after = Math.max(RULES.minDailyBudget, nextBudget(c.budget, factor));
    if (after >= c.budget) return out("hold", "Está mal, mas já está no orçamento mais baixo que o Google aceita.");
    return out("cut", n.sales3 > 0 ? `ROAS de ${x(roas)} em 3 dias, abaixo do mínimo de ${x(min)}.` : "Sem vendas nos últimos 3 dias.", after);
  }
  if (roas < min * RULES.raiseMargin) return out("hold", `ROAS de ${x(roas)} em 3 dias, perto do mínimo de ${x(min)}.`);

  const good = `ROAS de ${x(roas)} em 3 dias`;
  if (!info.raise) return out("hold", `${good}, mas a loja está em ${info.label}: não se sobe.`);
  if (n.sales3 < RULES.minSalesToRaise) return out("hold", `${good}, mas com menos de ${RULES.minSalesToRaise} vendas.`);
  if (since < RULES.daysBetweenChanges) return out("hold", `${good}, mas o orçamento mudou ou foi visto há menos de 2 dias.`);
  if (accountRoas === null || accountRoas < min) return out("hold", `${good}, mas a loja inteira está em ${x(accountRoas ?? 0)}, abaixo do mínimo.`);
  const after = nextBudget(c.budget, RULES.raiseFactor);
  if (input.campaignCap !== null && after > input.campaignCap) return out("hold", `${good}, mas passava o teto por campanha.`);
  return out("raise", `${good}, acima do mínimo de ${x(min)}.`, after);
}

/** Uma decisão por campanha. Conta suspensa: não há nada a decidir. */
export function decide(input: AgencyRulesInput): AgencyVerdict[] {
  if (input.suspended) return [];
  const account = closedWindow(input.campaigns.flatMap((c) => c.days), input.today, RULES.windowDays);
  const verdicts = input.campaigns.map((c) => judge(c, input, account.roas));
  if (input.storeCap === null) return verdicts;

  // Teto da loja: contam os cortes e as pausas de hoje; as subidas entram pela ordem do ROAS até encher.
  const live = new Map(input.campaigns.map((c) => [c.id, c.status === "ENABLED"]));
  let total = 0;
  for (const v of verdicts) {
    if (v.action === "resume" || (live.get(v.campaignId) && v.action !== "pause")) total += (v.action === "cut" ? v.after : v.before) ?? 0;
  }
  const raises = verdicts.filter((v) => v.action === "raise").sort((a, b) => (b.numbers.roas3 ?? 0) - (a.numbers.roas3 ?? 0));
  for (const v of raises) {
    const extra = (v.after ?? 0) - (v.before ?? 0);
    if (total + extra > input.storeCap + 0.005) {
      v.action = "hold";
      v.after = v.before;
      v.reason = `${v.reason} Mas passava o teto diário da loja.`;
    } else total += extra;
  }
  return verdicts;
}

/** Guarda quando cada orçamento mudou, comparando com a leitura anterior. Uma campanha nova conta como vista hoje. */
export function trackChange(
  previous: { budget: number | null; lastChange: AgencyCampaign["lastChange"] } | undefined,
  budget: number | null,
  today: string,
): AgencyCampaign["lastChange"] {
  if (!previous) return { dateKey: today, kind: "seen" };
  if (budget === null || previous.budget === null || Math.abs(budget - previous.budget) < 0.005) return previous.lastChange;
  return { dateKey: today, kind: budget > previous.budget ? "raise" : "cut" };
}
