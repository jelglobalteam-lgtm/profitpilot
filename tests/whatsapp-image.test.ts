import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { ImageError, imageSource, imageTokens, mediaUrl, openMedia, refusal, viewsByDay } from "../src/lib/whatsapp-image-core.ts";

const mediaKey = randomBytes(32);
const plain = randomBytes(50_001);
const sha256 = createHash("sha256").update(plain).digest();
const path = "/v/t62.7118-24/exemplo.enc?ccb=11-4&oe=ABC";

/** Cifra como o WhatsApp: AES-256-CBC e 10 bytes de HMAC no fim. */
function seal(data: Buffer, info: string) {
  const k = Buffer.from(hkdfSync("sha256", mediaKey, Buffer.alloc(0), info, 112));
  const c = createCipheriv("aes-256-cbc", k.subarray(16, 48), k.subarray(0, 16));
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([body, createHmac("sha256", k.subarray(48, 80)).update(k.subarray(0, 16)).update(body).digest().subarray(0, 10)]);
}

const ref = (message: unknown) => gzipSync(Buffer.from(JSON.stringify({ key: { id: "X" }, message }))).toString("base64");
const image = (extra: object = {}) => ({
  mimetype: "image/jpeg",
  mediaKey: mediaKey.toString("base64"),
  fileSha256: sha256.toString("base64"),
  fileLength: String(plain.length),
  directPath: path,
  url: `https://mmg.whatsapp.net${path}`,
  ...extra,
});

describe("imagem do WhatsApp a pedido", () => {
  it("abre a imagem tal como foi enviada", () => {
    const s = imageSource(ref({ imageMessage: image() }));
    assert.equal(s.url, `https://mmg.whatsapp.net${path}`);
    assert.equal(s.bytes, plain.length);
    assert.ok(openMedia(seal(plain, s.info), s).equals(plain));
  });

  it("aceita os dois formatos em que os bytes e o tamanho podem vir gravados", () => {
    const buf = (b: Buffer) => ({ type: "Buffer", data: b.toString("base64") });
    const s = imageSource(ref({ ephemeralMessage: { message: { imageMessage: image({ mediaKey: buf(mediaKey), fileSha256: buf(sha256), fileLength: { low: 50_001, high: 0 } }) } } }));
    assert.equal(s.bytes, 50_001);
    assert.ok(openMedia(seal(plain, s.info), s).equals(plain));
  });

  it("abre um jpg enviado como documento, e recusa um PDF", () => {
    const s = imageSource(ref({ documentMessage: image({ fileName: "foto.jpg" }) }));
    assert.ok(openMedia(seal(plain, "WhatsApp Document Keys"), s).equals(plain));
    assert.throws(() => imageSource(ref({ documentMessage: image({ mimetype: "application/pdf", fileName: "fatura.pdf" }) })), ImageError);
  });

  it("recusa visualização única, texto, referências estragadas e ficheiros grandes", () => {
    for (const m of [
      { viewOnceMessageV2: { message: { imageMessage: image() } } },
      { ephemeralMessage: { message: { viewOnceMessage: { message: { imageMessage: image() } } } } },
      { imageMessage: image({ viewOnce: true }) },
      { conversation: "olá" },
      { imageMessage: image({ mediaKey: "" }) },
      { imageMessage: image({ fileLength: 15_000_001 }) },
      null,
    ])
      assert.throws(() => imageSource(ref(m)), ImageError);
    assert.throws(() => imageSource("isto não é gzip"), ImageError);
  });

  it("recusa um ficheiro trocado, cortado ou com a chave errada", () => {
    const s = imageSource(ref({ imageMessage: image() }));
    const enc = seal(plain, s.info);
    const changed = Buffer.from(enc);
    changed[100] ^= 1;
    for (const bad of [changed, enc.subarray(0, -16), Buffer.alloc(0), Buffer.from("<html>")]) assert.throws(() => openMedia(bad, s), ImageError);
    assert.throws(() => openMedia(enc, { ...s, mediaKey: randomBytes(32) }), ImageError);
    assert.throws(() => openMedia(enc, { ...s, sha256: randomBytes(32) }), ImageError);
  });

  it("só vai buscar a endereços do WhatsApp", () => {
    assert.equal(mediaUrl("/v/a", "https://media-lis1-1.cdn.whatsapp.net/v/a"), "https://media-lis1-1.cdn.whatsapp.net/v/a");
    assert.equal(mediaUrl("/v/a", "https://exemplo.com/v/a"), "https://mmg.whatsapp.net/v/a");
    assert.equal(mediaUrl("/v/a", undefined), "https://mmg.whatsapp.net/v/a");
    assert.equal(mediaUrl(undefined, "https://mmg.whatsapp.net/v/b"), "https://mmg.whatsapp.net/v/b");
    for (const p of ["@exemplo.com/x", ".exemplo.com/x", "//exemplo.com/x", ":8080/x"]) assert.equal(mediaUrl(p, undefined), "");
    for (const u of ["http://mmg.whatsapp.net/x", "https://mmg.whatsapp.net:8443/x", "https://a:b@mmg.whatsapp.net/x", "https://whatsapp.net.exemplo.com/x", "https://169.254.169.254/x"])
      assert.equal(mediaUrl(undefined, u), "");
  });

  it("diz quando a imagem já não existe", () => {
    assert.match(refusal(410), /já não entrega/);
    assert.match(refusal(500), /mais tarde/);
  });

  it("conta por dia de Lisboa e por quem pediu", () => {
    assert.equal(imageTokens(960, 1280), 1610);
    const v = (at: string, requestedBy: string, ok = true) => ({ at: new Date(at), requestedBy, ok, tokens: ok ? 1000 : 0 });
    assert.deepEqual(viewsByDay([v("2026-07-01T22:59:00Z", "Chefe"), v("2026-07-01T23:01:00Z", "Chefe"), v("2026-07-02T10:00:00Z", "constructor"), v("2026-07-02T10:00:00Z", "Chefe", false)]), [
      { dia: "2026-07-02", abertas: 2, falhadas: 1, tokens: 2000, quem: { Chefe: 1, constructor: 1 } },
      { dia: "2026-07-01", abertas: 1, falhadas: 0, tokens: 1000, quem: { Chefe: 1 } },
    ]);
  });
});
