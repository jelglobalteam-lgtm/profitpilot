import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { homePathForMode, modeInferredFromPath, normalizeAppViewMode, targetPathAfterModeSwitch } from "@/lib/app-view-mode";
import { mobileNavForStoreScope, mobileOverflowNavItems, navItemsForStoreScope, pathAllowedForStoreScope } from "@/lib/nav";

describe("modo Agência", () => {
  it("guarda-se e reconhece-se pelo endereço", () => {
    assert.equal(normalizeAppViewMode("agency"), "agency");
    assert.equal(normalizeAppViewMode("outro"), "financial");
    assert.equal(modeInferredFromPath("/agencia/decisoes"), "agency");
    assert.equal(modeInferredFromPath("/agenciamento"), "financial");
    assert.equal(modeInferredFromPath("/operacao"), "operations");
  });
  it("mudar de modo leva sempre à página certa", () => {
    assert.equal(targetPathAfterModeSwitch("/dashboard", "agency"), "/agencia");
    assert.equal(targetPathAfterModeSwitch("/definicoes", "agency"), "/agencia");
    assert.equal(targetPathAfterModeSwitch("/agencia/criativos", "operations"), "/operacao");
    assert.equal(targetPathAfterModeSwitch("/agencia", "financial"), "/dashboard");
    assert.equal(targetPathAfterModeSwitch("/operacao", "financial"), "/dashboard");
    assert.equal(targetPathAfterModeSwitch("/definicoes", "financial"), null);
    assert.equal(homePathForMode("agency"), "/agencia");
  });
  it("o menu é o mesmo com e sem loja e cabe todo no telemóvel", () => {
    assert.deepEqual(navItemsForStoreScope("1", "agency"), navItemsForStoreScope(null, "agency"));
    const all = [...mobileNavForStoreScope(null, "agency"), ...mobileOverflowNavItems(null, "agency")].map((i) => i.href);
    for (const i of navItemsForStoreScope(null, "agency")) assert.ok(all.includes(i.href));
    assert.equal(pathAllowedForStoreScope("/agencia/criativos", null, "agency"), true);
  });
});
