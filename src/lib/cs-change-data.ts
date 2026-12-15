import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CsChange } from "@/models/CsChange";

export type ChangeStatus = "em_curso" | "por_validar" | "em_espera" | "validada" | "problema" | "resolvida";

const STATUSES = new Set<ChangeStatus>(["em_curso", "por_validar", "em_espera", "validada", "problema", "resolvida"]);

export type ChangeView = {
  id: string;
  store: string;
  shop: string;
  orderName: string;
  caseId: string | null;
  kind: string;
  summary: string;
  /** Antes e depois já em linhas de texto (artigo, preço, partes da PrimeFlow, morada). */
  before: string[];
  after: string[];
  steps: string[];
  doneBy: string;
  doneAt: string | null;
  status: ChangeStatus;
  validation: { checkedAt: string | null; attempts: number; checks: string[]; note: string };
  resolvedAt: string | null;
  resolvedNote: string;
  createdAt: string;
};

/** Documento tal como está na base de dados: as rotinas escrevem-no à mão, por isso tudo é opcional. */
type RawChange = {
  _id: mongoose.Types.ObjectId;
  store?: string;
  shop?: string;
  orderName?: string;
  caseId?: mongoose.Types.ObjectId | null;
  kind?: string;
  summary?: string;
  before?: unknown;
  after?: unknown;
  steps?: unknown;
  doneBy?: string;
  doneAt?: Date | string | null;
  status?: string;
  validation?: { checkedAt?: Date | string | null; attempts?: number; checks?: unknown; note?: string } | null;
  resolvedAt?: Date | string | null;
  resolvedNote?: string;
  createdAt?: Date | string;
};

const num = (v: number) => v.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return num(v);
  if (typeof v === "boolean") return v ? "sim" : "não";
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(", ");
  if (typeof v === "object") return Object.values(v as Record<string, unknown>).map(text).filter(Boolean).join(", ");
  return String(v);
}

function lines(v: unknown): string[] {
  if (!Array.isArray(v)) return typeof v === "string" && v ? [v] : [];
  return v.map(text).filter(Boolean);
}

function iso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Antes ou depois em linhas legíveis; campos desconhecidos aparecem como "campo: valor". */
function describe(side: unknown): string[] {
  if (side === null || side === undefined) return [];
  if (typeof side !== "object" || Array.isArray(side)) return [text(side)].filter(Boolean);
  const s = side as Record<string, unknown>;
  const out: string[] = [];
  const item = [text(s.item), text(s.variant)].filter(Boolean).join(" · ");
  if (item) out.push(item);
  if (s.price !== undefined && s.price !== null) out.push(`Preço de venda: ${text(s.price)}`);
  if (s.orderTotal !== undefined && s.orderTotal !== null) out.push(`Total da encomenda: ${text(s.orderTotal)}`);
  if (Array.isArray(s.parts)) {
    for (const p of s.parts) {
      if (!p || typeof p !== "object") {
        out.push(`PrimeFlow: ${text(p)}`);
        continue;
      }
      const part = p as Record<string, unknown>;
      const cost = part.cost === null || part.cost === undefined ? "" : `, custo ${text(part.cost)}`;
      const unpaid = part.unpaid === true ? " (por pagar)" : "";
      out.push(`PrimeFlow ${text(part.name)}: ${text(part.status)}${cost}${unpaid}`);
    }
  }
  if (s.address !== undefined && s.address !== null) out.push(`Morada: ${text(s.address)}`);
  const known = new Set(["item", "variant", "price", "orderTotal", "parts", "address"]);
  for (const [k, v] of Object.entries(s)) {
    if (known.has(k) || v === null || v === undefined || v === "") continue;
    out.push(`${k}: ${text(v)}`);
  }
  return out;
}

export async function loadChanges(workspaceId: string): Promise<ChangeView[]> {
  await connectToDatabase();
  const rows = await CsChange.find({ workspaceId: new mongoose.Types.ObjectId(workspaceId), deletedAt: null })
    .sort({ doneAt: -1, createdAt: -1 })
    .limit(300)
    .lean<RawChange[]>();
  return rows.map((r) => {
    const status = STATUSES.has(r.status as ChangeStatus) ? (r.status as ChangeStatus) : "por_validar";
    return {
      id: String(r._id),
      store: r.store ?? "",
      shop: r.shop ?? "",
      orderName: r.orderName ?? "",
      caseId: r.caseId ? String(r.caseId) : null,
      kind: r.kind ?? "outro",
      summary: r.summary ?? "",
      before: describe(r.before),
      after: describe(r.after),
      steps: lines(r.steps),
      doneBy: r.doneBy ?? "",
      doneAt: iso(r.doneAt),
      status,
      validation: {
        checkedAt: iso(r.validation?.checkedAt),
        attempts: typeof r.validation?.attempts === "number" ? r.validation.attempts : 0,
        checks: lines(r.validation?.checks),
        note: r.validation?.note ?? "",
      },
      resolvedAt: iso(r.resolvedAt),
      resolvedNote: r.resolvedNote ?? "",
      createdAt: iso(r.createdAt) ?? new Date(0).toISOString(),
    };
  });
}
