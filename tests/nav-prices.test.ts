import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeNavHref,
  mobileOverflowNavItems,
  navGroupsForStoreScope,
  pathAllowedForStoreScope,
} from "../src/lib/nav.ts";

const PRICES = "/produtos/ber/precos";
const hrefs = (storeId: string | null) => navGroupsForStoreScope(storeId).flatMap((g) => g.items).map((i) => i.href);

test("«Preços e BER» está no menu com e sem loja, no computador e no telemóvel", () => {
  for (const store of [null, "loja"]) {
    assert.equal(hrefs(store).filter((h) => h === PRICES).length, 1);
    assert.ok(mobileOverflowNavItems(store).some((i) => i.href === PRICES));
  }
});

test("mudar de loja, ou para «Todas as lojas», não sai dos preços", () => {
  assert.equal(pathAllowedForStoreScope(PRICES, "loja"), true);
  assert.equal(pathAllowedForStoreScope(PRICES, null), true);
  assert.equal(pathAllowedForStoreScope("/produtos/ber", null), false);
});

test("nos preços acende só «Preços e BER»; na Análise BER acende «Produtos»", () => {
  assert.equal(activeNavHref(PRICES, hrefs("loja")), PRICES);
  assert.equal(activeNavHref("/produtos/ber", hrefs("loja")), "/produtos");
});
