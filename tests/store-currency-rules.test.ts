import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { currencyToApply, paymentsBalanceCurrency } from "../src/lib/store-currency-rules.ts";

describe("currencyToApply", () => {
  it("devolve a moeda da Shopify quando a guardada é outra", () => {
    assert.equal(currencyToApply("USD", "gbp"), "GBP");
    assert.equal(currencyToApply(null, "EUR"), "EUR");
  });
  it("não muda nada quando são iguais", () => {
    assert.equal(currencyToApply("eur", "EUR"), null);
  });
  it("não muda nada quando a Shopify não responde", () => {
    assert.equal(currencyToApply("USD", null), null);
    assert.equal(currencyToApply("USD", ""), null);
  });
});

describe("paymentsBalanceCurrency", () => {
  it("prefere a moeda dos pagamentos à da loja", () => {
    assert.equal(paymentsBalanceCurrency({ currency: "GBP", paymentsPayoutCurrency: "usd" }, "EUR"), "USD");
    assert.equal(paymentsBalanceCurrency({ currency: "GBP", paymentsPayoutCurrency: null }, "EUR"), "GBP");
    assert.equal(paymentsBalanceCurrency({}, "EUR"), "EUR");
  });
});
