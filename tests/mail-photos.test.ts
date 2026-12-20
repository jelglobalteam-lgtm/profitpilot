import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { isHeic, isPhotoAttachment, photoToJpeg } from "../src/lib/mail/photos.ts";
import { parsePhotosLink } from "../src/lib/mail/case-photos.ts";
import { webmailPath } from "../src/lib/mail/imap-tools.ts";
import { jpegFileName } from "../src/lib/mail/photo-name.ts";

// Imagem sintética (degradê 320×240) gravada em HEIC/HEVC; não é fotografia de cliente.
const HEIC = readFileSync(path.join(import.meta.dirname, "fixtures", "sample.heic"));
const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

describe("isHeic", () => {
  it("reconhece pelo tipo, pelo nome e pelos primeiros bytes", () => {
    assert.equal(isHeic("image/heic"), true);
    assert.equal(isHeic("image/HEIF; name=x"), true);
    assert.equal(isHeic("application/octet-stream", "IMG_0001.HEIC"), true);
    assert.equal(isHeic("application/octet-stream", "foto.bin", HEIC), true);
    assert.equal(isHeic("image/jpeg", "foto.jpg"), false);
    assert.equal(isHeic("application/pdf", "fatura.pdf", Buffer.from("%PDF-1.7 ......")), false);
  });
});

describe("isPhotoAttachment", () => {
  it("conta HEIC enviada como octet-stream e ignora logótipos pequenos", () => {
    assert.equal(isPhotoAttachment({ contentType: "application/octet-stream", filename: "IMG_1.heic", size: 900_000 }), true);
    assert.equal(isPhotoAttachment({ contentType: "image/jpeg", filename: "a.jpg", size: 200_000 }), true);
    assert.equal(isPhotoAttachment({ contentType: "image/png", filename: "logo.png", size: 4_000 }), false);
    assert.equal(isPhotoAttachment({ contentType: "application/pdf", filename: "a.pdf", size: 200_000 }), false);
  });
});

describe("photoToJpeg", () => {
  it("converte HEIC para JPEG com as medidas certas", async () => {
    const out = await photoToJpeg(HEIC, { type: "image/heic", filename: "IMG_1.heic" });
    assert.ok(out);
    assert.equal(out.mimeType, "image/jpeg");
    assert.ok(isJpeg(out.data));
    assert.equal(out.width, 320);
    assert.equal(out.height, 240);
  });

  it("converte HEIC com tipo genérico e reduz ao máximo pedido", async () => {
    const out = await photoToJpeg(HEIC, { type: "application/octet-stream", filename: "x", maxPx: 160 });
    assert.ok(out);
    assert.equal(out.width, 160);
    assert.equal(out.height, 120);
  });

  it("mantém o caminho normal para JPEG/PNG", async () => {
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 50, height: 40, channels: 3, background: "#808080" } }).png().toBuffer();
    const out = await photoToJpeg(png, { type: "image/png" });
    assert.ok(out && isJpeg(out.data));
    assert.equal(out.width, 50);
  });

  it("devolve null quando não é imagem", async () => {
    assert.equal(await photoToJpeg(Buffer.from("isto não é uma imagem"), { type: "image/heic", filename: "a.heic" }), null);
  });
});

describe("parsePhotosLink", () => {
  it("lê a pasta e o uid do endereço do webmail", () => {
    const url = `https://mail.hostinger.com/3/${webmailPath("INBOX.A aguardar cliente", 4821)}`;
    assert.deepEqual(parsePhotosLink(url), { folder: "INBOX.A aguardar cliente", uid: 4821 });
    assert.deepEqual(parsePhotosLink("https://mail.hostinger.com/1/mailboxes/INBOX/77"), { folder: "INBOX", uid: 77 });
  });
  it("recusa endereços de outros sites ou sem uid", () => {
    assert.equal(parsePhotosLink("https://example.com/1/mailboxes/INBOX/77"), null);
    assert.equal(parsePhotosLink("https://mail.hostinger.com/1/mailboxes/INBOX"), null);
    assert.equal(parsePhotosLink("não é url"), null);
    assert.equal(parsePhotosLink(null), null);
  });
});

describe("jpegFileName", () => {
  it("não repete a extensão .jpg", () => {
    assert.equal(jpegFileName("1000472823.jpg"), "1000472823.jpg");
    assert.equal(jpegFileName("IMG_0001.JPEG"), "IMG_0001.jpg");
    assert.equal(jpegFileName("IMG_0001.HEIC"), "IMG_0001.jpg");
    assert.equal(jpegFileName("foto.jpg.jpg"), "foto.jpg");
    assert.equal(jpegFileName("captura.png"), "captura.jpg");
    assert.equal(jpegFileName("sem extensao"), "sem extensao.jpg");
    assert.equal(jpegFileName(""), "fotografia.jpg");
    assert.equal(jpegFileName(".jpg", "fotografia-2"), "fotografia-2.jpg");
  });
});
