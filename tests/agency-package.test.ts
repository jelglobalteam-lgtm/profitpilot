import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LINK_MARK, cleanTexts, linkOpen, needsWarning, packageMessage, packageProblems, textProblems, withLink, type PackageInput } from "@/lib/collection-flow/agency-core";
import { outboxRoutine, routineOf } from "@/lib/automations-core";

const image = { id: "1", name: "a.jpg", width: 1080, height: 1080, contentType: "image/jpeg" };
const input = (o: Partial<PackageInput> = {}): PackageInput => ({ title: "Cappotti", url: "https://loja.example/collections/cappotti", countries: ["IT"], headlines: ["Cappotti in lana"], descriptions: ["Scopri la nuova collezione."], images: [image], ...o });
const now = new Date("2027-01-10T12:00:00Z");
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);

describe("o que o pacote tem de ter", () => {
  it("completo, sem marca nem logótipo", () => assert.deepEqual(packageProblems(input()), []));
  it("medidas, quantidades e tamanhos do Google", () => {
    assert.match(packageProblems(input({ images: [{ ...image, width: 1000, height: 700 }] })).join(" "), /medida/);
    assert.match(packageProblems(input({ images: Array.from({ length: 21 }, () => image) })).join(" "), /máximo 20/);
    assert.match(packageProblems(input({ headlines: ["x".repeat(31)] })).join(" "), /30 caracteres/);
    assert.match(packageProblems(input({ descriptions: ["x".repeat(91)] })).join(" "), /90 caracteres/);
    assert.match(packageProblems(input({ countries: [] })).join(" "), /país/);
    assert.ok(packageProblems(input({ url: "http://loja.example" })).length);
    assert.ok(packageProblems(input({ url: "" })).length);
  });
  it("um texto a mais queixa-se, não desaparece", () => {
    const t = cleanTexts(["1", "2", "3", "4", "5", " 6 ", "7"], ["a", "", null]);
    assert.equal(t.headlines.length, 6);
    assert.deepEqual(t.descriptions, ["a"]);
    assert.match(textProblems(t).join(" "), /máximo 5/);
    assert.deepEqual(cleanTexts("x", undefined), { headlines: [], descriptions: [] });
  });
});

describe("mensagem", () => {
  it("em inglês, com o país e sem a ligação à vista na fila", () => {
    const m = packageMessage(input({ countries: ["IT", "GB"] }));
    assert.match(m, /Italy, United Kingdom/);
    assert.ok(m.includes(LINK_MARK));
    assert.doesNotMatch(m, /https?:/);
    assert.match(withLink(m, "https://app.example/entrega/$&x"), /entrega\/\$&x/);
  });
  it("tem a sua rotina, que se pode parar", () => {
    assert.equal(outboxRoutine("agencia", "agencia"), "agencia_envio");
    assert.ok(routineOf("agencia_envio")?.stop?.withAll);
  });
});

describe("ligação e aviso", () => {
  it("só abre ativa e dentro do prazo", () => {
    assert.ok(linkOpen({ active: true, expiresAt: ago(-1) }, now));
    assert.ok(!linkOpen({ active: false, expiresAt: ago(-1) }, now));
    assert.ok(!linkOpen({ active: true, expiresAt: now }, now));
    assert.ok(!linkOpen(null, now));
  });
  it("avisa uma vez, 24 horas depois de a mensagem sair mesmo", () => {
    const p = { active: true, receivedAt: null, warnedAt: null };
    assert.ok(needsWarning(p, ago(24), now));
    assert.ok(!needsWarning(p, ago(23), now));
    assert.ok(!needsWarning(p, null, now));
    assert.ok(!needsWarning({ ...p, receivedAt: now }, ago(48), now));
    assert.ok(!needsWarning({ ...p, warnedAt: now }, ago(48), now));
    assert.ok(!needsWarning({ ...p, active: false }, ago(48), now));
  });
});
