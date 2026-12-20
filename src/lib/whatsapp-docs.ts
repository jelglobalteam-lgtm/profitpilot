import "server-only";

/**
 * Texto de um documento recebido no WhatsApp (PDF, zip, txt, csv, xlsx).
 * A app guarda só o texto (cifrado), nunca o ficheiro: cabe na base gratuita.
 */
/** Até 2 milhões de caracteres por ficheiro (uma conversa exportada pode ser longa). */
export const DOC_TEXT_MAX = 2_000_000;

type Kind = "pdf" | "zip" | "texto" | "folha" | null;

export function docKind(bytes: Uint8Array, fileName: string, mimetype: string): Kind {
  const name = fileName.toLowerCase();
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf";
  if (/\.(xlsx|xls)$/.test(name) || /spreadsheet|ms-excel/.test(mimetype)) return "folha";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "zip";
  if (/\.(txt|csv)$/.test(name) || /^text\//.test(mimetype)) return "texto";
  return null;
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  return (await extractText(pdf, { mergePages: true })).text;
}

async function sheetText(bytes: Uint8Array): Promise<string> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(bytes, { type: "array" });
  return wb.SheetNames.map((n) => `# ${n}\n${XLSX.utils.sheet_to_csv(wb.Sheets[n])}`).join("\n\n");
}

const utf8 = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: false }).decode(b);

export async function extractDocText(bytes: Uint8Array, fileName: string, mimetype: string): Promise<string> {
  const kind = docKind(bytes, fileName, mimetype);
  if (kind === "pdf") return (await pdfText(bytes)).slice(0, DOC_TEXT_MAX);
  if (kind === "folha") return (await sheetText(bytes)).slice(0, DOC_TEXT_MAX);
  if (kind === "texto") return utf8(bytes).slice(0, DOC_TEXT_MAX);
  if (kind === "zip") {
    const { unzipSync } = await import("fflate");
    const entries = unzipSync(bytes, { filter: (f) => f.originalSize <= 10_000_000 });
    const parts: string[] = [];
    let size = 0;
    for (const [name, data] of Object.entries(entries)) {
      if (size >= DOC_TEXT_MAX || name.endsWith("/")) continue;
      const k = docKind(data, name, "");
      if (!k || k === "zip") continue;
      const t = k === "pdf" ? await pdfText(data) : k === "folha" ? await sheetText(data) : utf8(data);
      if (!t.trim()) continue;
      parts.push(`## ${name}\n${t}`);
      size += t.length;
    }
    return parts.join("\n\n").slice(0, DOC_TEXT_MAX);
  }
  return "";
}
