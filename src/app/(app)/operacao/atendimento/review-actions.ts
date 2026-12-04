"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { CsReviewItem } from "@/models/CsReviewItem";

type Result = { ok?: boolean; error?: string };
const AREAS = new Set(["rotina", "app", "regra", "outro"]);
const STATUSES = new Set(["por_avaliar", "decidido", "descartado"]);

async function editor() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (roleRank(user.role) < roleRank("editor")) return null;
  await connectToDatabase();
  return new mongoose.Types.ObjectId(user.workspaceId);
}

/** Acrescenta um ponto a avaliar escrito à mão pelo Emanuel. */
export async function addReviewItemAction(input: { area: string; title: string; detail: string }): Promise<Result> {
  const wid = await editor();
  if (!wid) return { error: "Sem permissão." };
  const title = String(input.title ?? "").trim().slice(0, 300);
  if (!title) return { error: "Escreva o ponto." };
  await CsReviewItem.create({
    workspaceId: wid,
    area: AREAS.has(input.area) ? input.area : "outro",
    title,
    detail: String(input.detail ?? "").trim().slice(0, 5000),
    createdBy: "Emanuel",
  });
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}

/** Marca um ponto como decidido, descartado ou de novo por avaliar, com a decisão em texto. */
export async function setReviewStatusAction(id: string, status: string, decision: string): Promise<Result> {
  const wid = await editor();
  if (!wid) return { error: "Sem permissão." };
  if (!mongoose.isValidObjectId(id) || !STATUSES.has(status)) return { error: "Pedido inválido." };
  const res = await CsReviewItem.updateOne(
    { _id: id, workspaceId: wid, deletedAt: null },
    {
      $set: {
        status,
        decision: String(decision ?? "").trim().slice(0, 5000),
        decidedAt: status === "por_avaliar" ? null : new Date(),
      },
    },
  );
  if (res.matchedCount === 0) return { error: "Ponto não encontrado." };
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}
