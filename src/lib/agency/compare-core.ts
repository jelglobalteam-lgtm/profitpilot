import { closedWindow, daysApart, decide, shiftDay, type AgencyCampaign, type AgencyDay } from "@/lib/agency/rules-core";

/**
 * Comparação entre o que se fez na conta Google e o que as regras da app diriam em cada um desses dias.
 * Contas puras: os orçamentos de cada dia reconstroem-se a partir do histórico de alterações do Google.
 */
export type AccountChange = {
  /** Identificador do Google: a mesma alteração nunca se guarda duas vezes. */
  eventId: string;
  /** Hora na conta Google, «2026-06-20 08:15:00». */
  at: string;
  dateKey: string;
  campaignId: string;
  field: "budget" | "status";
  created: boolean;
  before: number | null;
  after: number | null;
  statusBefore: string;
  statusAfter: string;
  by: string;
};

type ChangedCampaign = { status?: string; campaignBudget?: string };
type ChangedBudget = { amountMicros?: string };
export type ChangeEventRow = {
  changeEvent?: {
    resourceName?: string;
    changeDateTime?: string;
    changeResourceType?: string;
    changeResourceName?: string;
    resourceChangeOperation?: string;
    userEmail?: string;
    campaign?: string;
    oldResource?: { campaign?: ChangedCampaign; campaignBudget?: ChangedBudget };
    newResource?: { campaign?: ChangedCampaign; campaignBudget?: ChangedBudget };
  };
};

const tail = (r: string | undefined) => r?.split("/").pop() ?? "";
const money = (micros: string | undefined) => (micros === undefined || micros === "" ? null : Math.round(Number(micros) / 10_000) / 100);

/** Traduz o histórico do Google. O orçamento é um recurso à parte: `budgets` diz de que campanha é cada um. */
export function accountChanges(rows: ChangeEventRow[], budgets: Map<string, string>): AccountChange[] {
  const owner = new Map(budgets);
  for (const { changeEvent: e } of rows) {
    const b = e?.newResource?.campaign?.campaignBudget;
    const id = tail(e?.campaign) || (e?.changeResourceType === "CAMPAIGN" ? tail(e.changeResourceName) : "");
    if (b && id && !owner.has(b)) owner.set(b, id);
  }
  return rows.flatMap(({ changeEvent: e }): AccountChange[] => {
    if (!e?.resourceName || !e.changeDateTime) return [];
    const op = e.resourceChangeOperation;
    const base = { eventId: e.resourceName, at: e.changeDateTime.slice(0, 19), dateKey: e.changeDateTime.slice(0, 10), created: op === "CREATE", by: e.userEmail ?? "", before: null, after: null, statusBefore: "", statusAfter: "" };
    if (e.changeResourceType === "CAMPAIGN_BUDGET") {
      const campaignId = tail(e.campaign) || owner.get(e.changeResourceName ?? "") || "";
      const after = money(e.newResource?.campaignBudget?.amountMicros);
      return campaignId && after !== null ? [{ ...base, campaignId, field: "budget", before: money(e.oldResource?.campaignBudget?.amountMicros), after }] : [];
    }
    if (e.changeResourceType !== "CAMPAIGN") return [];
    const campaignId = tail(e.campaign) || tail(e.changeResourceName);
    const statusAfter = op === "REMOVE" ? "REMOVED" : (e.newResource?.campaign?.status ?? "");
    return campaignId && statusAfter ? [{ ...base, campaignId, field: "status", statusBefore: e.oldResource?.campaign?.status ?? "", statusAfter }] : [];
  });
}

export type CompareCampaign = { id: string; name: string; status: string; budget: number | null; sharedBudget: boolean; days: AgencyDay[] };
export type CompareRules = { breakeven: number; startBudget: number; campaignCap: number | null; storeCap: number | null };
export type MoveKind = "raise" | "cut" | "pause";
export type Move = { action: MoveKind; before: number | null; after: number | null };
export type CompareKind = "same" | "opposite" | "agencyOnly" | "appOnly" | "open";
export type CompareRow = {
  id: string;
  dateKey: string;
  campaignId: string;
  campaignName: string;
  kind: CompareKind;
  agency: Move | null;
  by: string;
  app: Move | null;
  /** O que a app disse nesse dia, também quando esperava. */
  appReason: string;
  /** Primeiro dia seguido em que a app já o dizia. */
  appSince: string | null;
  roasBefore: number | null;
  /** ROAS dos 3 dias seguintes; null enquanto não acabarem ou se não houve gasto. */
  roasAfter: number | null;
  better: "app" | "agency" | null;
};

/** Dias em que a mesma opinião conta como a mesma decisão: a agência revê as campanhas dia sim, dia não. */
export const MATCH_DAYS = 2;
const AFTER_DAYS = 3;

const isUp = (m: Move) => m.action === "raise";

/** Juntam-se as mudanças do mesmo dia: conta o ponto de partida e o de chegada. */
function agencyMoves(changes: AccountChange[]) {
  const byDay = new Map<string, AccountChange[]>();
  for (const c of changes) byDay.set(c.dateKey, [...(byDay.get(c.dateKey) ?? []), c]);
  return [...byDay].flatMap(([dateKey, list]): { dateKey: string; move: Move; by: string }[] => {
    // No dia em que nasce, mexer na campanha é montá-la, e não decidir sobre ela.
    if (list.some((c) => c.created)) return [];
    const by = list[list.length - 1].by;
    const status = list.filter((c) => c.field === "status");
    const budget = list.filter((c) => c.field === "budget");
    const before = budget[0]?.before ?? null;
    const after = budget[budget.length - 1]?.after ?? null;
    if (status.length && status[status.length - 1].statusAfter !== "ENABLED" && status[0].statusBefore !== "PAUSED") return [{ dateKey, move: { action: "pause", before, after: null }, by }];
    // Voltar a ligar não se compara: a app nunca propõe ligar o que não pausou.
    if (status.length && status[status.length - 1].statusAfter === "ENABLED" && status[0].statusBefore !== "ENABLED") return [];
    if (before === null || after === null || Math.abs(after - before) < 0.005) return [];
    return [{ dateKey, move: { action: after > before ? "raise" : "cut", before, after }, by }];
  });
}

/** Como estava a campanha no início do dia. null: ainda não existia. */
function stateOn(c: CompareCampaign, changes: AccountChange[], day: string): Pick<AgencyCampaign, "status" | "budget" | "lastChange"> | null {
  if (changes.some((x) => x.created && x.field === "status" && x.dateKey >= day)) return null;
  const at = (field: AccountChange["field"]) => {
    const list = changes.filter((x) => x.field === field);
    return { last: list.filter((x) => x.dateKey < day).pop(), next: list.find((x) => x.dateKey >= day) };
  };
  const b = at("budget");
  const s = at("status");
  const status = s.last?.statusAfter ?? s.next?.statusBefore ?? c.status;
  const kind = !b.last || b.last.before === null || b.last.after === null ? "seen" : b.last.after > b.last.before ? "raise" : "cut";
  return {
    status: status === "ENABLED" ? "ENABLED" : "PAUSED",
    budget: b.last ? b.last.after : b.next ? b.next.before : c.budget,
    lastChange: b.last ? { dateKey: b.last.dateKey, kind } : null,
  };
}

export function compareWithAccount(input: { campaigns: CompareCampaign[]; changes: AccountChange[]; rules: CompareRules; from: string; today: string }): CompareRow[] {
  const { campaigns, rules, from, today } = input;
  const changes = new Map<string, AccountChange[]>();
  for (const c of [...input.changes].sort((a, b) => a.at.localeCompare(b.at))) changes.set(c.campaignId, [...(changes.get(c.campaignId) ?? []), c]);

  type Said = { dateKey: string; move: Move | null; reason: string };
  const said = new Map<string, Said[]>();
  for (let day = from; day <= today; day = shiftDay(day, 1)) {
    const live = campaigns.flatMap((c): AgencyCampaign[] => {
      const s = stateOn(c, changes.get(c.id) ?? [], day);
      return s ? [{ id: c.id, name: c.name, sharedBudget: c.sharedBudget, days: c.days, pausedByState: false, ...s }] : [];
    });
    // Compara-se com a loja livre para subir, como a agência trabalha.
    for (const v of decide({ state: "scale_on", suspended: false, today: day, ...rules, campaigns: live })) {
      const move = v.action === "raise" || v.action === "cut" || v.action === "pause" ? { action: v.action, before: v.before, after: v.action === "pause" ? null : v.after } : null;
      said.set(v.campaignId, [...(said.get(v.campaignId) ?? []), { dateKey: day, move, reason: v.reason }]);
    }
  }

  const rows: CompareRow[] = [];
  for (const c of campaigns) {
    const own = said.get(c.id) ?? [];
    const row = (o: Pick<CompareRow, "dateKey" | "kind" | "agency" | "by" | "app" | "appReason" | "appSince">) => {
      const end = shiftDay(o.dateKey, AFTER_DAYS + 1);
      const roasAfter = end <= today ? closedWindow(c.days, end, AFTER_DAYS).roas : null;
      let better: CompareRow["better"] = null;
      if (roasAfter !== null && o.kind !== "same" && o.kind !== "open") {
        const good = roasAfter >= rules.breakeven;
        // Quem quis gastar mais tem razão se a campanha deu lucro a seguir; quem quis gastar menos, se deu prejuízo.
        better = o.agency ? (isUp(o.agency) === good ? "agency" : "app") : isUp(o.app!) === good ? "app" : "agency";
      }
      rows.push({ ...o, id: `${c.id}-${o.dateKey}-${o.kind}`, campaignId: c.id, campaignName: c.name, roasBefore: closedWindow(c.days, o.dateKey, AFTER_DAYS).roas, roasAfter, better });
    };

    /** Séries seguidas da mesma opinião da app. Depois de cada mudança na conta começa outra. */
    const runs = (list: Said[]) => {
      const out: { dateKey: string; move: Move; reason: string }[][] = [];
      for (const { dateKey, move, reason } of list) {
        if (!move) continue;
        const last = out[out.length - 1];
        const prev = last?.[last.length - 1];
        if (prev && isUp(prev.move) === isUp(move) && daysApart(dateKey, prev.dateKey) <= MATCH_DAYS) last.push({ dateKey, move, reason });
        else out.push([{ dateKey, move, reason }]);
      }
      return out;
    };
    const alone = (list: ReturnType<typeof runs>, final: boolean) => {
      for (const r of list) {
        const waiting = final && daysApart(today, r[0].dateKey) < MATCH_DAYS;
        row({ dateKey: r[0].dateKey, kind: waiting ? "open" : "appOnly", agency: null, by: "", app: r[0].move, appReason: r[0].reason, appSince: null });
      }
    };

    let after = "";
    for (const a of agencyMoves(changes.get(c.id) ?? []).filter((m) => m.dateKey >= from && m.dateKey <= today)) {
      const list = runs(own.filter((s) => s.dateKey > after && s.dateKey <= a.dateKey));
      const last = list[list.length - 1];
      const now = last?.[last.length - 1];
      // A mesma direção vale até 2 dias antes; a contrária só se a app o dizia nesse próprio dia.
      const near = now ? daysApart(a.dateKey, now.dateKey) : Infinity;
      const hit = now && near <= (isUp(now.move) === isUp(a.move) ? MATCH_DAYS : 0) ? now : null;
      if (hit) list.pop();
      alone(list, false);
      const same = hit && isUp(hit.move) === isUp(a.move);
      row({
        dateKey: a.dateKey,
        kind: hit ? (same ? "same" : "opposite") : "agencyOnly",
        agency: a.move,
        by: a.by,
        app: hit?.move ?? null,
        appReason: hit?.reason ?? own.find((s) => s.dateKey === a.dateKey)?.reason ?? "",
        appSince: hit && last[0].dateKey < a.dateKey ? last[0].dateKey : null,
      });
      after = a.dateKey;
    }
    alone(runs(own.filter((s) => s.dateKey > after)), true);
  }
  return rows.sort((a, b) => b.dateKey.localeCompare(a.dateKey) || a.campaignName.localeCompare(b.campaignName));
}

export type CompareSummary = { total: number; same: number; opposite: number; agencyOnly: number; appOnly: number; open: number; appBetter: number; agencyBetter: number; unknown: number };

export function compareSummary(rows: CompareRow[]): CompareSummary {
  const n = (k: CompareKind) => rows.filter((r) => r.kind === k).length;
  const s = { same: n("same"), opposite: n("opposite"), agencyOnly: n("agencyOnly"), appOnly: n("appOnly"), open: n("open") };
  const differ = rows.filter((r) => r.kind !== "same" && r.kind !== "open");
  const appBetter = differ.filter((r) => r.better === "app").length;
  const agencyBetter = differ.filter((r) => r.better === "agency").length;
  return { ...s, total: s.same + differ.length, appBetter, agencyBetter, unknown: differ.length - appBetter - agencyBetter };
}
