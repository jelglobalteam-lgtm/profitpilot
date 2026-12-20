import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import * as XLSX from "xlsx";
import { docKind, extractDocText } from "@/lib/whatsapp-docs";
// @ts-expect-error módulo JavaScript da ponte (sem tipos)
import { documentoAceite, partesDoZip } from "../whatsapp-ponte/mensagem.mjs";

describe("WhatsApp: texto dos documentos", () => {
  it("lê o _chat.txt de uma exportação em zip", async () => {
    const zip = zipSync({ "_chat.txt": strToU8("[20/12/26, 18:00:00] Ana: fatura enviada") });
    assert.equal(docKind(zip, "WhatsApp Chat - Grupo.zip", "application/zip"), "zip");
    const t = await extractDocText(zip, "WhatsApp Chat - Grupo.zip", "application/zip");
    assert.match(t, /_chat\.txt/);
    assert.match(t, /fatura enviada/);
  });
  it("lê txt e folhas de cálculo", async () => {
    assert.equal(await extractDocText(strToU8("olá"), "nota.txt", "text/plain"), "olá");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["encomenda", "valor"], ["A1", 10]]), "Folha1");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
    const t = await extractDocText(bytes, "lista.xlsx", "");
    assert.match(t, /encomenda,valor/);
  });
  it("ignora formatos desconhecidos", async () => {
    assert.equal(await extractDocText(new Uint8Array([1, 2, 3]), "foto.heic", "image/heic"), "");
  });
  it("a ponte só descarrega documentos aceites até 3 MB", () => {
    const base = { kind: "documento", fileName: "fatura.pdf", mimetype: "application/pdf", fileLength: 50_000 };
    assert.equal(documentoAceite(base), true);
    assert.equal(documentoAceite({ ...base, fileLength: 4_000_000 }), false);
    assert.equal(documentoAceite({ ...base, kind: "imagem" }), false);
    assert.equal(documentoAceite({ ...base, fileName: "video.mov", mimetype: "video/quicktime" }), false);
    assert.equal(documentoAceite({ ...base, fileName: "WhatsApp Chat - X.zip", mimetype: "application/zip" }), true);
    // conversa exportada com multimédia: zip grande aceite, a ponte abre-o
    assert.equal(documentoAceite({ ...base, fileName: "WhatsApp Chat - X.zip", mimetype: "application/zip", fileLength: 40_000_000 }), true);
    assert.equal(documentoAceite({ ...base, fileName: "WhatsApp Chat - X.zip", mimetype: "application/zip", fileLength: 400_000_000 }), false);
  });
  it("de um zip só seguem o chat, PDFs e folhas até 3 MB", () => {
    const big = new Uint8Array(3_000_001);
    const partes = partesDoZip({
      "_chat.txt": strToU8("x"),
      "00000012-fatura.pdf": strToU8("%PDF"),
      "00000013-PHOTO.jpg": strToU8("jpg"),
      "00000014-VIDEO.mp4": strToU8("mp4"),
      "enorme.pdf": big,
      "__MACOSX/._chat.txt": strToU8("x"),
    });
    assert.deepEqual(partes.map((p: { nome: string }) => p.nome).sort(), ["00000012-fatura.pdf", "_chat.txt"]);
  });
});
