"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { normalizePhone } from "@/lib/whatsapp-bridge-core";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";

type Result = { ok?: boolean; error?: string };

async function admin() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (roleRank(user.role) < roleRank("admin")) return { user: null as never, error: "Só o proprietário ou um administrador pode ligar o WhatsApp." };
  return { user, error: null };
}

/** Pede à ponte um código de ligação para o número indicado (vale 2 horas). */
export async function requestWhatsAppPairingAction(phoneRaw: string): Promise<Result> {
  const { user, error } = await admin();
  if (error) return { error };
  const phone = normalizePhone(String(phoneRaw ?? ""));
  if (!phone) return { error: "Número inválido: escreva o número português (9 algarismos) ou o indicativo e o número, por exemplo 351912345678." };
  await connectToDatabase();
  const existing = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (existing && String(existing.workspaceId) !== String(user.workspaceId)) {
    return { error: "O WhatsApp já está ligado a outro espaço de trabalho." };
  }
  await WhatsAppBridge.updateOne(
    { key: "default" },
    {
      $set: {
        workspaceId: new mongoose.Types.ObjectId(user.workspaceId),
        mode: "ligar",
        phone,
        pairingRequestedAt: new Date(),
        pairingCode: "",
        pairingCodeAt: null,
        lastError: "",
        updatedBy: new mongoose.Types.ObjectId(user.id),
      },
    },
    { upsert: true },
  );
  revalidatePath("/operacao/whatsapp");
  return { ok: true };
}

/** Para a ponte e apaga a sessão guardada. No telemóvel, o dispositivo deve ser removido também. */
export async function stopWhatsAppBridgeAction(): Promise<Result> {
  const { user, error } = await admin();
  if (error) return { error };
  await connectToDatabase();
  await WhatsAppBridge.updateOne(
    { key: "default", workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
    {
      $set: {
        mode: "parado",
        authState: "",
        pairingCode: "",
        pairingCodeAt: null,
        updatedBy: new mongoose.Types.ObjectId(user.id),
      },
    },
  );
  revalidatePath("/operacao/whatsapp");
  return { ok: true };
}
