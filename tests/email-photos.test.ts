import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PHOTOS_LOADING, applyLine, mergePhotos, needsOtherEmails, sizedSiteImage, takeLines, type ClientMail, type EmailPhoto } from "@/lib/email-photos-core";
import { mapLimit, photoParts } from "@/lib/mail/case-photos";

const photo = (hash: string, dataUrl: string | null = `data:${hash}`): EmailPhoto => ({ index: 0, name: hash, converted: false, dataUrl, hash });
const other = (id: string) => ({ id, name: id, src: id, older: true });
const others = (ids: string[], pdfs = 0): ClientMail => ({ photos: ids.map(other), unreadable: 0, fromOthers: true, pdfs });

describe("fotografias que chegam uma a uma", () => {
  it("guarda a linha cortada a meio para a seguinte", () => {
    const one = JSON.stringify({ photo: photo("a") });
    const first = takeLines(`${one}\n${one.slice(0, 20)}`);
    assert.equal(first.lines.length, 1);
    const second = takeLines(`${first.rest}${one.slice(20)}\n{"done":true,"pdfs":2}\n`);
    assert.equal(second.rest, "");
    const s = [...first.lines, ...second.lines].reduce(applyLine, PHOTOS_LOADING);
    assert.deepEqual([s.photos.length, s.done, s.pdfs, s.error], [2, true, 2, ""]);
  });

  it("uma falha a meio deixa à vista as que já chegaram", () => {
    const s = [{ photo: photo("a") }, { error: "caiu" }].reduce(applyLine, PHOTOS_LOADING);
    assert.deepEqual([s.photos.length, s.done, s.error], [1, true, "caiu"]);
    assert.equal(needsOtherEmails(s, 1), true);
  });

  it("só procura noutros emails quando as do caso não chegam", () => {
    const got = (n: number) => ({ ...PHOTOS_LOADING, done: true, photos: Array.from({ length: n }, (_, i) => photo(String(i))) });
    assert.equal(needsOtherEmails({ ...got(0), done: false }, 4), false);
    assert.equal(needsOtherEmails(got(4), 4), false);
    assert.equal(needsOtherEmails(got(2), 4), true);
    assert.equal(needsOtherEmails(got(0), 0), true);
    // Mostram-se 10 no máximo: um caso com 15 não obriga a procurar.
    assert.equal(needsOtherEmails(got(10), 15), false);
  });

  it("junta as dos outros emails sem repetir e conta os PDF uma vez", () => {
    const own = { ...PHOTOS_LOADING, done: true, pdfs: 1, photos: [photo("a"), photo("b", null)] };
    const m = mergePhotos(own, others(["a", "c"], 5));
    assert.deepEqual(m.photos.map((p) => [p.id, !!p.older]), [["a", false], ["c", true]]);
    assert.deepEqual([m.unreadable, m.fromOthers, m.pdfs], [1, true, 1]);
    assert.equal(mergePhotos(own, others(["a"])).fromOthers, false);
    const again = mergePhotos({ ...own, error: "caiu" }, { ...others(["c"], 5), unreadable: 1 });
    assert.deepEqual([again.pdfs, again.unreadable], [5, 1]);
    assert.equal(mergePhotos(own, others(Array.from({ length: 12 }, (_, i) => `o${i}`))).photos.length, 9);
    assert.equal(mergePhotos(own, { ...others(Array.from({ length: 12 }, (_, i) => `o${i}`)), unreadable: 2 }).photos.length, 7);
  });
});

describe("partes do email que são fotografias", () => {
  it("apanha imagens e HEIC, pela ordem, e deixa logótipos, PDF e reencaminhados", () => {
    const big = 200_000;
    const { parts, pdfs, whole } = photoParts({
      type: "multipart/mixed",
      childNodes: [
        { part: "1", type: "text/html", size: big },
        { part: "2", type: "image/png", size: big, dispositionParameters: { filename: "a.png" } },
        { part: "3", type: "image/png", size: 4_000 },
        { part: "4", type: "application/octet-stream", size: big, parameters: { name: "IMG.HEIC" } },
        { part: "5", type: "application/pdf", size: big },
        { part: "6", type: "message/rfc822", disposition: "attachment", size: big, childNodes: [{ part: "6.1", type: "image/jpeg", size: big }] },
      ],
    } as unknown as Parameters<typeof photoParts>[0]);
    assert.deepEqual(parts.map((p) => [p.part, p.index]), [["2", 0], ["4", 2]]);
    assert.deepEqual([pdfs, whole], [1, false]);
    assert.equal(photoParts({ type: "multipart/mixed", childNodes: [{ part: "1", type: "message/rfc822", disposition: "inline" }] } as never).whole, true);
  });

  it("um ficheiro sem tipo vale pelo nome", () => {
    const file = (part: string, name: string) => ({ part, type: "application/octet-stream", size: 200_000, dispositionParameters: { filename: name } });
    const r = photoParts({ type: "multipart/mixed", childNodes: [file("1", "IMG.JPG"), file("4", "a.jfif"), file("2", "x.pdf"), file("3", "x.zip")] } as never);
    assert.deepEqual(r.parts.map((p) => [p.part, p.type]), [["1", "image/jpeg"], ["4", "image/jpeg"]]);
    assert.equal(r.pdfs, 1);
  });

  it("mapLimit mantém a ordem e não passa do limite", async () => {
    let now = 0;
    let max = 0;
    const out = await mapLimit([5, 1, 3, 2], 2, async (n) => {
      max = Math.max(max, ++now);
      await new Promise((r) => setTimeout(r, n * 3));
      now--;
      return n * 10;
    });
    assert.deepEqual(out, [50, 10, 30, 20]);
    assert.equal(max, 2);
  });
});

describe("imagem do site à medida", () => {
  it("só mexe nas do Shopify e mantém o resto da ligação", () => {
    assert.equal(sizedSiteImage("https://cdn.shopify.com/a.jpg?v=1", 1000), "https://cdn.shopify.com/a.jpg?v=1&width=1000");
    assert.equal(sizedSiteImage("https://example.com/a.jpg", 1000), "https://example.com/a.jpg");
    assert.equal(sizedSiteImage("não é ligação", 1000), "não é ligação");
  });
});
