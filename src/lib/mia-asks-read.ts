import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { MIA_ASKS } from "@/lib/cs-mia-batch";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";

/**
 * Os últimos pedidos à Mia, sem a resposta dela nem o registo das comparações: pesam mais do que o resto e quase ninguém os usa
 * (`reply` vem vazio). O Atendimento, o contador do separador Mia, o «Para decidir» e a página WhatsApp usam esta mesma leitura.
 */
export async function loadMiaAsks(workspaceId: string): Promise<CsMiaMessageDoc[]> {
  await connectToDatabase();
  return CsMiaMessage.find({ workspaceId: new mongoose.Types.ObjectId(workspaceId), deletedAt: null, ...MIA_ASKS })
    .select("-reply -asked -reviewNote")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean<CsMiaMessageDoc[]>();
}
