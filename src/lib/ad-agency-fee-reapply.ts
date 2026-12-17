import "server-only";

import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { AdAccount } from "@/models/AdAccount";
import { ManualAdSpend } from "@/models/ManualAdSpend";
import { reapplyAgencyFeeToLines } from "@/lib/ad-spend-save";
import type { AdSpendLineStored } from "@/lib/ad-spend-platforms";

export type AgencyFeeReapplyResult =
  | { applied: true; days: number; storeId: string }
  | { applied: false; reason: "not_found" | "shared_platform" };

/**
 * Aplica a taxa de agência (%) da conta a todos os dias já gravados da loja
 * nessa plataforma. Só quando a loja tem uma única conta ligada nessa
 * plataforma: com várias contas a linha do dia junta-as e não se sabe a parte
 * de cada uma.
 */
export async function reapplyAgencyFeeForAccount(
  workspaceId: string,
  accountId: string,
): Promise<AgencyFeeReapplyResult> {
  await connectToDatabase();
  const acc = await AdAccount.findOne({
    _id: accountId,
    workspaceId: new mongoose.Types.ObjectId(workspaceId),
    deletedAt: null,
  }).lean();
  if (!acc) return { applied: false, reason: "not_found" };

  const siblings = await AdAccount.countDocuments({
    storeId: acc.storeId,
    platform: acc.platform,
    deletedAt: null,
  });
  if (siblings > 1) return { applied: false, reason: "shared_platform" };

  const pct = Number(acc.apiAgencyFeePercent ?? 0);
  const docs = await ManualAdSpend.find({
    storeId: acc.storeId,
    "lines.platform": acc.platform,
  })
    .select("_id lines")
    .lean();

  const ops = docs.map((d) => {
    const day = reapplyAgencyFeeToLines(
      (d.lines ?? []) as unknown as AdSpendLineStored[],
      acc.platform as AdSpendLineStored["platform"],
      pct,
    );
    return {
      updateOne: {
        filter: { _id: d._id },
        update: {
          $set: {
            extraFee: day.extraFee,
            inputExtraFee: day.inputExtraFee,
            lines: day.lines,
          },
        },
      },
    };
  });
  if (ops.length) await ManualAdSpend.bulkWrite(ops as never);
  return { applied: true, days: ops.length, storeId: String(acc.storeId) };
}
