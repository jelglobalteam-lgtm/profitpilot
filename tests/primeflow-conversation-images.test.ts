import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { photoToJpeg } from "../src/lib/mail/photos.ts";
import {
  MAX_IMAGE_CHARS,
  MAX_IMAGES,
  conversationImages,
  imagesContent,
  readLimited,
  safeImageUrl,
  type ImageLoader,
} from "../src/lib/primeflow/conversation-images.ts";

const link = (n: number) => `https://ficheiros.example.com/${n}.png?assinatura=x`;
const att = (n: number) => ({ status: "true", attachment_link: link(n) });
/** Forma da documentação: "No attachment present" quando a mensagem não tem imagens. */
const talk = {
  suppliers: [
    { supplier_name: "Loja A - Ana", conversation: [{ description: "size chart", created_by: "Ana", created_at: "2026-01-01", attachment: [att(1)] }] },
    {
      supplier_name: "Loja B - Rui",
      conversation: [
        { description: "<b>S-3XL</b>", created_by: "Rui", created_at: "2026-01-02", attachment: [att(2), att(3)] },
        { description: "ok", created_by: "Rui", created_at: "2026-01-03", attachment: "No attachment present" },
      ],
    },
  ],
};
const many = (n: number) => ({ suppliers: [{ supplier_name: "X", conversation: [{ attachment: Array.from({ length: n }, (_, i) => att(i)) }] }] });
const load =
  (size: number): ImageLoader =>
  async () => ({ data: "a".repeat(size), mimeType: "image/jpeg" });
const texts = (c: Awaited<ReturnType<typeof imagesContent>>) => c.map((x) => (x.type === "text" ? x.text : "")).join("\n");
const count = (c: Awaited<ReturnType<typeof imagesContent>>) => c.filter((x) => x.type === "image").length;

describe("imagens da conversa de cotação", () => {
  it("lê os anexos e ignora as mensagens sem imagem", () => {
    const all = conversationImages(talk);
    assert.deepEqual(all.map((i) => [i.n, i.by, i.note]), [[1, "Ana", "size chart"], [2, "Rui", "S-3XL"], [3, "Rui", "S-3XL"]]);
    assert.deepEqual(conversationImages({}), []);
  });
  it("filtra pelo fornecedor", () => {
    assert.deepEqual(conversationImages(talk, "loja b").map((i) => i.url), [link(2), link(3)]);
  });
  it("só aceita ligações https a um domínio", () => {
    for (const bad of ["http://a.com/x.png", "https://127.0.0.1/x", "https://[::1]/x", "https://localhost/x", "https://a.internal/x", "https://a.com:8443/x", "x", null]) {
      assert.equal(safeImageUrl(bad), "");
    }
    assert.equal(safeImageUrl(link(1)), link(1));
  });
  it("devolve no máximo 8 por chamada e diz por onde continuar", async () => {
    const images = conversationImages(many(MAX_IMAGES + 2));
    const first = await imagesContent(images, 1, load(10));
    assert.equal(count(first), MAX_IMAGES);
    assert.match(texts(first), /image_from=9/);
    const rest = await imagesContent(images, 9, load(10));
    assert.equal(count(rest), 2);
    assert.doesNotMatch(texts(rest), /image_from/);
  });
  it("para antes do limite total e continua na imagem que ficou de fora", async () => {
    const c = await imagesContent(conversationImages(many(4)), 1, load(1_400_000));
    assert.equal(count(c), 2);
    assert.match(texts(c), /image_from=3/);
  });
  it("uma imagem grande de mais ou que falha não estraga as outras", async () => {
    const images = conversationImages(talk);
    const c = await imagesContent(images, 1, async (url) => {
      if (url === link(1)) throw new Error("resposta 403");
      return { data: "a".repeat(url === link(2) ? MAX_IMAGE_CHARS + 1 : 5), mimeType: "image/jpeg" };
    });
    assert.equal(count(c), 1);
    assert.match(texts(c), /Imagem 1 de 3[^]*resposta 403[^]*Imagem 2 de 3[^]*demasiado grande/);
  });
  it("corta a transferência acima do limite, com ou sem content-length", async () => {
    assert.equal((await readLimited(new Response("abc"), 3)).toString(), "abc");
    await assert.rejects(readLimited(new Response("abcd"), 3), /MB/);
    await assert.rejects(readLimited(new Response("abcd", { headers: { "content-length": "4" } }), 3), /MB/);
  });
  it("uma tabela em PNG transparente fica com fundo branco", async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const jpg = await photoToJpeg(png, { type: "image/png" });
    assert.ok(jpg);
    const { data } = await sharp(jpg.data).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data[0] > 250);
  });
});
