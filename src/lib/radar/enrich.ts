import "server-only";
import type mongoose from "mongoose";
import { MAX_IMAGE_BYTES } from "@/lib/collection-build/assets";
import { linkKind } from "@/lib/radar/core";
import { MaterialError, downloadAdImage, readAdMaterial } from "@/lib/radar/material";
import { RadarImage } from "@/models/RadarImage";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";

const PARALLEL = 3;
/** Cada anúncio lido custa um crédito: só os que esperam aprovação, poucos de cada vez e no máximo 3 tentativas. */
const PER_RUN = 20;
const MAX_TRIES = 3;

const materialKey = () => process.env.SCRAPECREATORS_API_KEY?.trim() ?? "";
export const materialReady = () => Boolean(materialKey());

/** Reduz até caber no limite dos Ficheiros, sem perder mais tamanho do que o preciso. */
async function fit(bytes: Buffer): Promise<{ bytes: Buffer; width: number; height: number }> {
  const { default: sharp } = await import("sharp");
  for (const [side, quality] of [[2048, 90], [2048, 80], [1600, 80], [1200, 75]]) {
    const { data, info } = await sharp(bytes, { failOn: "none" }).rotate().resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    if (data.length <= MAX_IMAGE_BYTES) return { bytes: data, width: info.width, height: info.height };
  }
  throw new MaterialError("A imagem do anúncio é grande demais.", false);
}

/**
 * Junta a imagem e a ligação da loja às sugestões que ainda não as têm. O que uma pessoa já juntou não se toca.
 * Nunca lança: devolve o aviso a mostrar, e o que faltar junta-se à mão.
 */
export async function enrichSuggestions(workspaceId: mongoose.Types.ObjectId, i: { until: number; paused: () => Promise<boolean> }): Promise<string> {
  const key = materialKey();
  if (!key) return "";
  let warning = "";
  try {
    const rows = await ResearchSuggestion.find({ workspaceId, status: "por_aprovar", source: "radar", adId: { $type: "string" }, "auto.done": { $ne: true }, "auto.tries": { $not: { $gte: MAX_TRIES } } })
      .sort({ spendEur: -1 }).limit(PER_RUN).select("adId storeLink image").lean();
    let next = 0;
    let stop = false;
    const worker = async () => {
      while (!stop && next < rows.length) {
        if (Date.now() > i.until || (await i.paused())) {
          stop = true;
          break;
        }
        const s = rows[next++];
        const open = { _id: s._id, status: "por_aprovar" as const };
        try {
          if (s.storeLink && s.image) {
            await ResearchSuggestion.updateOne(open, { $set: { "auto.done": true } });
            continue;
          }
          const m = await readAdMaterial(s.adId!, key);
          if (m.storeLink) await ResearchSuggestion.updateOne({ ...open, storeLink: "" }, { $set: { storeLink: m.storeLink, kind: linkKind(m.storeLink) ?? "", "auto.link": true } });
          if (m.imageUrl && !s.image) {
            const file = await fit(await downloadAdImage(m.imageUrl));
            await RadarImage.updateOne(
              { suggestionId: s._id },
              { $set: { workspaceId, bytes: file.bytes, contentType: "image/jpeg", width: file.width, height: file.height } },
              { upsert: true },
            );
            const r = await ResearchSuggestion.updateOne(open, { $set: { "auto.image": { width: file.width, height: file.height, sourceUrl: m.imageUrl } } });
            // Decidida enquanto se descarregava: não fica uma imagem perdida.
            if (!r.matchedCount) await RadarImage.deleteOne({ suggestionId: s._id });
          }
          const missing = [!m.imageUrl && "a imagem", !m.storeLink && "a ligação da loja"].filter(Boolean).join(" e ");
          await ResearchSuggestion.updateOne(open, { $set: { "auto.done": true, "auto.note": missing ? `O anúncio não traz ${missing}.` : "" } });
        } catch (e) {
          const known = e instanceof MaterialError;
          if (known && e.fatal) {
            stop = true;
            warning = `${e.message} Junte as imagens e as ligações à mão.`;
            break;
          }
          await ResearchSuggestion.updateOne(open, { $inc: { "auto.tries": 1 }, $set: { "auto.note": known ? e.message : "A imagem não ficou guardada." } });
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  } catch {
    warning = "Não foi possível juntar as imagens. Junte-as à mão.";
  }
  return warning;
}
