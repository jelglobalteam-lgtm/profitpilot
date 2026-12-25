import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";

/**
 * Espaço de trabalho da JEL: o que tem o WhatsApp e as rotinas ligados. O conector das rotinas (lojas, caixas de email,
 * PrimeFlow) só usa credenciais daqui. Sem ele, lança: nunca se procura em todos.
 */
export async function ownerWorkspaceId(): Promise<mongoose.Types.ObjectId> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (!bridge?.workspaceId) throw new Error("Não se sabe qual é o espaço de trabalho das rotinas: falta a ligação do WhatsApp na app.");
  return new mongoose.Types.ObjectId(String(bridge.workspaceId));
}
