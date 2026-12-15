"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { CsChange } from "@/models/CsChange";

type Result = { ok?: boolean; error?: string };

async function editor() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (roleRank(user.role) < roleRank("editor")) return null;
  await connectToDatabase();
  return new mongoose.Types.ObjectId(user.workspaceId);
}

const stamp = () =>
  new Date().toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * O Emanuel dá um problema por resolvido (com uma nota) ou pede ao chefe que volte a conferir a alteração.
 * O chefe e as rotinas nunca escrevem "resolvida": é só daqui.
 */
export async function setChangeStatusAction(id: string, status: "resolvida" | "por_validar", note: string): Promise<Result> {
  const wid = await editor();
  if (!wid) return { error: "Sem permissão." };
  if (!mongoose.isValidObjectId(id) || (status !== "resolvida" && status !== "por_validar")) return { error: "Pedido inválido." };
  const clean = String(note ?? "").trim().slice(0, 2000);
  const filter =
    status === "resolvida"
      ? { _id: id, workspaceId: wid, deletedAt: null, status: "problema" }
      : { _id: id, workspaceId: wid, deletedAt: null, status: { $in: ["problema", "resolvida", "validada", "em_espera"] } };
  const update =
    status === "resolvida"
      ? {
          $set: { status, resolvedAt: new Date(), resolvedNote: clean },
          $push: { steps: `${stamp()}: problema dado por resolvido pelo Emanuel${clean ? `: ${clean}` : ""}` },
        }
      : {
          $set: { status, resolvedAt: null },
          $push: { steps: `${stamp()}: o Emanuel pediu ao chefe para voltar a validar${clean ? `: ${clean}` : ""}` },
        };
  const res = await CsChange.updateOne(filter, update);
  if (res.matchedCount === 0) return { error: "A alteração já não está nesse estado. Atualize a página." };
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}
