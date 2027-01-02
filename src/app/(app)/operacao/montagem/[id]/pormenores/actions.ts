"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, type CurrentUser } from "@/lib/auth";
import { decideDetail, markDetail, unmarkDetail, type MarkInput } from "@/lib/page-details/service";

type Result = { ok?: boolean; error?: string };

async function run(buildId: string, work: (user: CurrentUser) => Promise<void>): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    await work(user);
    revalidatePath(`/operacao/montagem/${buildId}/pormenores`);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro inesperado." };
  }
}

export async function markAction(i: MarkInput): Promise<Result> {
  return run(String(i.buildId), (u) => markDetail(u, { ...i, buildId: String(i.buildId), productKey: String(i.productKey), was: i.was ? String(i.was) : undefined }));
}
export async function unmarkAction(buildId: string, productKey: string, selector: string): Promise<Result> {
  return run(String(buildId), (u) => unmarkDetail(u, String(buildId), String(productKey), String(selector)));
}
export async function decideAction(buildId: string, id: string, ok: boolean, seen: string): Promise<Result> {
  return run(String(buildId), (u) => decideDetail(u, String(id), ok === true, String(seen)));
}
