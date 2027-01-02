import "server-only";
import mongoose from "mongoose";
import { inParallel } from "@/lib/radar/parallel";
import { RadarImage } from "@/models/RadarImage";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";

const SIDE = 256;
/** Quantas miniaturas em falta se fazem ao abrir a lista. As outras ficam para a vez seguinte. */
const PER_LOAD = 40;

export async function thumbOf(bytes: Buffer): Promise<string> {
  const { default: sharp } = await import("sharp");
  const out = await sharp(bytes, { failOn: "none" }).rotate().resize({ width: SIDE, height: SIDE, fit: "cover" }).flatten({ background: "#ffffff" }).webp({ quality: 60 }).toBuffer();
  return `data:image/webp;base64,${out.toString("base64")}`;
}

/** Faz as miniaturas das sugestões guardadas antes de elas existirem. Uma que falhe mostra a imagem inteira. */
export async function fillThumbs(workspaceId: mongoose.Types.ObjectId, ids: mongoose.Types.ObjectId[]): Promise<Map<string, string>> {
  const made = new Map<string, string>();
  if (!ids.length) return made;
  const rows = await RadarImage.find({ workspaceId, suggestionId: { $in: ids.slice(0, PER_LOAD) } }).select("suggestionId bytes");
  await inParallel(rows, 4, async () => false, async (r) => {
    const thumb = await thumbOf(Buffer.from(r.bytes)).catch(() => "");
    if (!thumb) return;
    made.set(String(r.suggestionId), thumb);
    await ResearchSuggestion.updateOne({ _id: r.suggestionId, workspaceId }, { $set: { "auto.thumb": thumb } }, { timestamps: false });
  });
  return made;
}
