import type mongoose from "mongoose";
import { WhatsAppBridge, type WhatsAppBridgeDoc } from "@/models/WhatsAppBridge";

/**
 * A ponte sem a sessão cifrada do WhatsApp, que pesa perto de 190 KB e só a própria ponte usa. Em `authState` vem apenas se
 * há sessão guardada, que é o que bridgeStatus precisa. Quem nem disso precisa lê com `.select("-authState")`.
 */
export async function bridgeWithoutSession(filter: { key: string; workspaceId?: mongoose.Types.ObjectId }): Promise<WhatsAppBridgeDoc | null> {
  const [b] = await WhatsAppBridge.aggregate<WhatsAppBridgeDoc>([
    { $match: filter },
    { $limit: 1 },
    { $set: { authState: { $cond: [{ $gt: ["$authState", ""] }, "guardada", ""] } } },
  ]);
  return b ?? null;
}
