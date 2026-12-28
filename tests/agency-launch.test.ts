import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { campaignName, deliveryProblems, earliestPublish, imageSlot, type DeliveryInput } from "@/lib/agency/launch-core";
import { budgetOperation, demandGenOperations, fromMicros, resultResource, statusOperation, toMicros } from "@/lib/agency/google-core";

const img = (id: string, width = 1200, height = 1200) => ({ id, name: `${id}.jpg`, width, height, contentType: "image/jpeg" });
const good: DeliveryInput = { name: "Vestidos", url: "https://www.exemplo.test/collections/vestidos", countries: ["IT"], headlines: ["Título"], descriptions: ["Texto"], images: [img("a"), img("b", 960, 1200)] };
const settings = { businessName: "Exemplo", logoUrl: "https://cdn.shopify.com/s/files/logo.png", hosts: ["exemplo.test"] };
const problems = (o: Partial<DeliveryInput>, s = {}) => deliveryProblems({ ...good, ...o }, { ...settings, ...s });

describe("entrega", () => {
  it("medidas que o Google aceita", () => {
    assert.equal(imageSlot(1200, 628), "marketingImages");
    assert.equal(imageSlot(1200, 1200), "squareMarketingImages");
    assert.equal(imageSlot(960, 1200), "portraitMarketingImages");
    assert.equal(imageSlot(1080, 1920), "tallPortraitMarketingImages");
    assert.equal(imageSlot(1000, 1500), null);
    assert.equal(imageSlot(200, 200), null);
    assert.equal(imageSlot(0, 0), null);
  });
  it("completa: nada a resolver", () => assert.deepEqual(problems({}), []));
  it("endereço só https e só da própria loja", () => {
    assert.equal(problems({ url: "http://exemplo.test/x" }).length, 1);
    assert.equal(problems({ url: "https://outra.test/x" }).length, 1);
    assert.equal(problems({ url: "https://exemplo.test.mau.test/x" }).length, 1);
    assert.equal(problems({ url: "https://exemplo.test@mau.test/x" }).length, 1);
  });
  it("imagens: 20 no máximo, medidas, formato e pelo menos uma 1:1 ou 1,91:1", () => {
    assert.deepEqual(problems({ images: Array.from({ length: 20 }, (_, i) => img(String(i))) }), []);
    assert.equal(problems({ images: Array.from({ length: 21 }, (_, i) => img(String(i))) }).length, 1);
    assert.equal(problems({ images: [img("a"), img("b", 1000, 1500)] }).length, 1);
    assert.equal(problems({ images: [img("a", 960, 1200)] }).length, 1);
    assert.equal(problems({ images: [img("a"), { ...img("b"), contentType: "image/webp" }] }).length, 1);
  });
  it("textos dentro dos limites do Google", () => {
    assert.equal(problems({ headlines: ["x".repeat(30)] }).length, 0);
    assert.equal(problems({ headlines: ["x".repeat(31)] }).length, 1);
    assert.equal(problems({ descriptions: ["x".repeat(91)] }).length, 1);
    assert.equal(problems({ headlines: ["a", "b", "c", "d", "e", "f"] }).length, 1);
    assert.equal(problems({ headlines: ["Igual", "igual"] }).length, 1);
    assert.equal(problems({ headlines: [" "] }).length, 1);
  });
  it("marca e logótipo vêm das definições", () => assert.equal(problems({}, { businessName: "", logoUrl: "" }).length, 2));
  it("o logótipo só pode vir da loja ou da Shopify", () => {
    assert.equal(problems({}, { logoUrl: "https://exemplo.test/logo.png" }).length, 0);
    assert.equal(problems({}, { logoUrl: "https://169.254.169.254/x" }).length, 1);
  });
  it("publica no dia seguinte e o nome tem um código único", () => {
    assert.equal(earliestPublish("2026-06-30"), "2026-07-01");
    assert.equal(campaignName({ id: "0123456789abcdef01234567", name: " Vestidos " }), "Vestidos [PP-01234567]");
  });
});

describe("pedidos ao Google", () => {
  it("valores em micros, ao cêntimo e como texto", () => {
    assert.equal(toMicros(33.8), "33800000");
    assert.equal(toMicros(20.1 * 1.3), "26130000");
    assert.equal(fromMicros("20000000"), 20);
    assert.equal(fromMicros(undefined), null);
  });
  it("orçamento e estado mudam só o campo pedido", () => {
    assert.deepEqual(budgetOperation("111-222-3333", "customers/1112223333/campaignBudgets/9", 26), {
      campaignBudgetOperation: { update: { resourceName: "customers/1112223333/campaignBudgets/9", amountMicros: "26000000" }, updateMask: "amountMicros" },
    });
    assert.deepEqual(statusOperation("1112223333", "7", "PAUSED"), {
      campaignOperation: { update: { resourceName: "customers/1112223333/campaigns/7", status: "PAUSED" }, updateMask: "status" },
    });
  });
  it("recusa o orçamento de outra conta, zero e identificadores estranhos", () => {
    assert.throws(() => budgetOperation("1112223333", "customers/999/campaignBudgets/9", 26));
    assert.throws(() => budgetOperation("1112223333", "customers/1112223333/campaignBudgets/9", 0));
    assert.throws(() => statusOperation("1112223333", "7/../8", "PAUSED"));
  });
  it("a campanha nasce em pausa, com orçamento próprio, país e língua", () => {
    const ops = demandGenOperations({
      customerId: "1112223333", name: "Vestidos", dailyBudget: 20, countries: ["DE", "AT"], finalUrl: good.url, businessName: "Exemplo",
      headlines: ["Título", " "], descriptions: ["Texto"], logo: "customers/1112223333/assets/1",
      images: [{ asset: "customers/1112223333/assets/2", width: 1200, height: 1200 }, { asset: "customers/1112223333/assets/3", width: 960, height: 1200 }],
    }) as Record<string, { create: Record<string, unknown> }>[];
    assert.equal(ops[0].campaignBudgetOperation.create.explicitlyShared, false);
    assert.equal(ops[1].campaignOperation.create.status, "PAUSED");
    assert.equal(ops[1].campaignOperation.create.advertisingChannelType, "DEMAND_GEN");
    const criteria = ops.filter((o) => o.adGroupCriterionOperation).map((o) => o.adGroupCriterionOperation.create);
    assert.deepEqual(criteria.map((c) => c.location ?? c.language), [
      { geoTargetConstant: "geoTargetConstants/2276" }, { geoTargetConstant: "geoTargetConstants/2040" }, { languageConstant: "languageConstants/1001" },
    ]);
    const ad = (ops.at(-1)!.adGroupAdOperation.create.ad as { demandGenMultiAssetAd: Record<string, unknown[]> }).demandGenMultiAssetAd;
    assert.equal(ad.squareMarketingImages.length, 1);
    assert.equal(ad.portraitMarketingImages.length, 1);
    assert.deepEqual(ad.headlines, [{ text: "Título" }]);
  });
  it("lê os nomes devolvidos", () => assert.deepEqual(resultResource({ mutateOperationResponses: [{ assetResult: { resourceName: "a" } }, {}] }, "assetResult"), ["a"]));
});
