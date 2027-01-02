"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import mongoose from "mongoose";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { MAX_RESULTS, countryCode, filterProblem, isMethod } from "@/lib/radar/core";
import type { ApproveMode } from "@/lib/radar/decision-core";
import { approveSuggestion, keepSuggestion, rejectSuggestion, setStoreLink, type Destination } from "@/lib/radar/suggestions";
import { reuseImage } from "@/lib/radar/approved";
import { syncPieces } from "@/lib/collection-flow/pieces";
import { canApprove, NO_APPROVAL } from "@/lib/collection-approval";
import { RadarSettings } from "@/models/RadarSettings";

type Result<T = object> = ({ ok: true } & T) | { ok?: false; error: string };

async function run<T extends object>(work: (user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>) => Promise<T | void>): Promise<Result<T>> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    const out = await work(user);
    revalidatePath("/pesquisa");
    return { ok: true, ...(out ?? {}) } as Result<T>;
  } catch (e) {
    const issue = (e as { issues?: { message?: string }[] }).issues?.[0]?.message;
    return { error: issue ?? (e instanceof Error ? e.message : "Erro inesperado.") };
  }
}

export async function setStoreLinkAction(id: string, link: string): Promise<Result> {
  return run((user) => setStoreLink(user, String(id), String(link)));
}

export async function keepSuggestionAction(id: string, keep: boolean): Promise<Result> {
  return run((user) => keepSuggestion(user, String(id), keep === true));
}

export async function rejectSuggestionAction(id: string, reason: string, note: string): Promise<Result> {
  return run((user) => rejectSuggestion(user, String(id), String(reason), String(note ?? "")));
}

/** Numa coleção já aprovada: a imagem do anúncio como referência ou como criativo. */
export async function reuseImageAction(id: string, mode: ApproveMode, confirmed: boolean): Promise<Result<{ buildId: string }>> {
  return run(async (user) => {
    const out = await reuseImage(user, String(id), mode === "tal_como_esta" ? "tal_como_esta" : "refazer", confirmed === true);
    revalidatePath("/operacao/montagem", "layout");
    return out;
  });
}

const approveSchema = z.object({
  id: z.string(),
  mode: z.enum(["refazer", "tal_como_esta"]),
  confirmed: z.boolean(),
  storeId: z.string().max(24),
  to: z.union([z.object({ buildId: z.string().min(1) }).strict(), z.object({ tag: z.string(), title: z.string() }).strict()]),
});

export async function approveSuggestionAction(input: { id: string; mode: ApproveMode; confirmed: boolean; storeId: string; to: Destination }): Promise<Result<{ buildId: string }>> {
  return run(async (user) => {
    const d = approveSchema.parse(input);
    const out = await approveSuggestion(user, d.id, d.mode, d.confirmed, d.to, d.storeId);
    // A sugestão já está aprovada: se a loja de origem não responder, as peças leem-se depois na Montagem.
    await syncPieces(out.buildId, user.workspaceId).catch(() => undefined);
    revalidatePath("/operacao/montagem");
    return out;
  });
}

/** Lojas a deixar de fora: quem aprova pode mudar. Horário, países e custo por mil: só o proprietário. */
export async function saveIgnoredAction(text: string): Promise<Result> {
  return run(async (user) => {
    if (!canApprove(user)) throw new Error(NO_APPROVAL);
    const ignored = [...new Set(String(text).split(/[\n,]+/).map((s) => s.trim().toLowerCase().slice(0, 100)).filter(Boolean))].slice(0, 300);
    await connectToDatabase();
    await RadarSettings.updateOne({ workspaceId: new mongoose.Types.ObjectId(user.workspaceId) }, { $set: { ignored } }, { upsert: true });
  });
}

const filtersSchema = z.object({
  filters: z.array(z.object({ key: z.string().max(40), value: z.number("Escreva um número em cada filtro.") })).max(20),
  methods: z.array(z.string().max(40)).max(10),
  onlyClothes: z.boolean(),
  limit: z.number("Máximo de sugestões inválido.").int("O máximo de sugestões é um número inteiro.").min(1, "Pelo menos 1 sugestão por pesquisa.").max(MAX_RESULTS, `No máximo ${MAX_RESULTS} sugestões por pesquisa.`),
});

/** Filtros e métodos da pesquisa: muda quem aprova coleções. Valem para o radar e para o assistente. */
export async function saveFiltersAction(input: { filters: { key: string; value: number }[]; methods: string[]; onlyClothes: boolean; limit: number }): Promise<Result> {
  return run(async (user) => {
    if (!canApprove(user)) throw new Error(NO_APPROVAL);
    const d = filtersSchema.parse(input);
    const bad = filterProblem(d.filters);
    if (bad) throw new Error(bad);
    if (new Set(d.filters.map((f) => f.key)).size !== d.filters.length) throw new Error("Há um filtro repetido.");
    await connectToDatabase();
    await RadarSettings.updateOne(
      { workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
      { $set: { filters: d.filters, methods: [...new Set(d.methods.filter(isMethod))], onlyClothes: d.onlyClothes, limit: d.limit } },
      { upsert: true },
    );
  });
}

export async function saveRadarSettingsAction(input: { enabled: boolean; countries: string; cpmEur: number }): Promise<Result> {
  return run(async (user) => {
    if (user.role !== "owner") throw new Error("Só o proprietário muda estas definições.");
    const parts = String(input.countries).split(/[\s,;]+/).filter(Boolean);
    const countries = [...new Set(parts.map((p) => countryCode(p)))];
    if (!countries.length || countries.includes(null)) throw new Error("Escreva os países da UE pelo código, por exemplo DE, FR, NL.");
    const cpmEur = z.number("Custo por mil inválido.").min(1, "O custo por mil tem de ser pelo menos 1 €.").max(100, "O custo por mil não pode passar de 100 €.").parse(input.cpmEur);
    await connectToDatabase();
    await RadarSettings.updateOne({ workspaceId: new mongoose.Types.ObjectId(user.workspaceId) }, { $set: { enabled: Boolean(input.enabled), countries, cpmEur } }, { upsert: true });
  });
}
