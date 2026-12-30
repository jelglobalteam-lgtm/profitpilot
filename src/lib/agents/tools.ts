import "server-only";
import mongoose from "mongoose";
import { AGENT_TOOLS, callProblem } from "@/lib/agents/core";
import type { Agent } from "@/lib/agents/keys";
import { loadPause } from "@/lib/automation-pause";
import { pauseNotice } from "@/lib/automation-pause-core";
import { connectToDatabase } from "@/lib/db";
import { FOUND_BY_CLAUDE, RADAR_ROUTINE, adLibraryUrl, linkKind } from "@/lib/radar/core";
import { REJECT_REASONS, type RejectReason } from "@/lib/radar/decision-core";
import { loadRadarSettings } from "@/lib/radar/run";
import { CompetitorStore } from "@/models/CompetitorStore";
import { ResearchKeyword } from "@/models/ResearchKeyword";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";

type Args = Record<string, unknown>;
type Handler = (agent: Agent, args: Args) => Promise<unknown>;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

/** Endereço sem parâmetros nem barra final: a mesma peça partilhada com outro «utm» é a mesma peça. */
function cleanLink(v: string): string {
  const u = new URL(v);
  return `https://${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "").toLowerCase()}`;
}

const HANDLERS: Record<string, Handler> = {
  async research_context(agent) {
    const { workspaceId } = agent;
    const [settings, keywords, competitors, decided] = await Promise.all([
      loadRadarSettings(workspaceId),
      ResearchKeyword.find({ workspaceId, deletedAt: null }).select("text country").limit(200).lean(),
      CompetitorStore.find({ workspaceId, deletedAt: null, status: { $ne: "discarded" } }).select("name competitorLink country niche").limit(200).lean(),
      ResearchSuggestion.find({ workspaceId, status: { $ne: "por_aprovar" } }).sort({ updatedAt: -1 }).limit(50).select("title domain status decision tags").lean(),
    ]);
    return {
      countries: settings.countries,
      ignored: settings.ignored,
      keywords: keywords.map((k) => ({ text: k.text, country: k.country ?? "" })),
      competitors: competitors.map((c) => ({ id: String(c._id), name: c.name, link: c.competitorLink, country: c.country ?? "" })),
      decisions: decided.map((d) => ({
        title: d.title, domain: d.domain, result: d.status, tags: d.tags,
        reason: d.status === "rejeitada" ? [REJECT_REASONS[d.decision?.reason as RejectReason], d.decision?.note].filter(Boolean).join(": ") : "",
      })),
    };
  },

  async suggestion_propose(agent, a) {
    const link = text(a.store_link, 2000);
    const kind = linkKind(link);
    if (!kind || kind === "page") throw new Error("A ligação tem de ser de uma coleção ou de um produto.");
    const clean = cleanLink(link);
    const domain = new URL(clean).hostname;
    const { ignored } = await loadRadarSettings(agent.workspaceId);
    if (ignored.some((i) => domain === i || domain.endsWith(`.${i}`))) throw new Error("Essa loja está na lista «Ignorar».");
    const r = await ResearchSuggestion.updateOne(
      { workspaceId: agent.workspaceId, piece: `loja|${clean}` },
      { $setOnInsert: { source: "concorrente", tags: [FOUND_BY_CLAUDE], title: text(a.title, 300), body: text(a.reason, 1000), country: text(a.country, 40), domain, pageName: domain, storeLink: link, kind } },
      { upsert: true },
    );
    return r.upsertedCount ? { ok: true, message: "Ficou por aprovar." } : { ok: false, message: "Esta peça já tinha sido sugerida." };
  },

  async suggestions_pending(agent) {
    const rows = await ResearchSuggestion.find({ workspaceId: agent.workspaceId, status: "por_aprovar", "check.status": "por_conferir" }).sort({ spendEur: -1 }).limit(30).lean();
    return rows.map((s) => ({
      id: String(s._id), title: s.title, text: s.body, page: s.pageName, domain: s.domain, country: s.country, estimated_spend_eur: s.spendEur, days: s.days,
      ad: s.adId ? adLibraryUrl(s.adId) : null, store_link: s.storeLink || null, image: s.image?.url || null,
    }));
  },

  async suggestion_check(agent, a) {
    if (a.result !== "passa" && a.result !== "rever") throw new Error("O resultado é «passa» ou «rever».");
    const note = text(a.note, 500);
    if (a.result === "rever" && !note) throw new Error("Escreva o que é preciso rever.");
    const id = String(a.id);
    if (!mongoose.isValidObjectId(id)) throw new Error("Sugestão não encontrada.");
    const r = await ResearchSuggestion.updateOne({ _id: id, workspaceId: agent.workspaceId, status: "por_aprovar" }, { $set: { check: { status: a.result, note, at: new Date() } } });
    if (!r.matchedCount) throw new Error("Esta sugestão já foi decidida ou não existe.");
    return { ok: true };
  },
};

export async function callAgentTool(agent: Agent, name: string, args: Args): Promise<unknown> {
  const bad = callProblem(agent.scopes, name, args);
  if (bad) throw new Error(bad);
  await connectToDatabase();
  if (AGENT_TOOLS.find((t) => t.name === name)?.writes) {
    const pause = await loadPause(RADAR_ROUTINE);
    if (pause.paused) throw new Error(pauseNotice(pause));
  }
  return HANDLERS[name](agent, args);
}
