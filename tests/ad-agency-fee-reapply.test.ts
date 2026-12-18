import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reapplyAgencyFeeToLines } from "@/lib/ad-spend-save";

const google = {
  platform: "google" as const,
  inputAmount: 118.52,
  inputCurrency: "USD",
  amount: 106.02,
  fxRate: 0.89453,
  extraFee: 0,
  inputExtraFee: null,
  agencyFeePercent: 0,
  agencyFeeAmount: 0,
  inputAgencyFeeAmount: null,
};

describe("taxa de agência aplicada a dias já importados", () => {
  it("soma 10% do gasto Google ao dia (106,02 € → taxa 10,60 €)", () => {
    const day = reapplyAgencyFeeToLines([google], "google", 10);
    assert.equal(day.lines[0].agencyFeePercent, 10);
    assert.equal(day.lines[0].agencyFeeAmount, 10.6);
    assert.equal(day.lines[0].inputAgencyFeeAmount, 11.85);
    assert.equal(day.amount, 106.02);
    assert.equal(day.extraFee, 10.6);
  });

  it("não mexe nas outras plataformas e mantém a fee fixa", () => {
    const meta = { ...google, platform: "meta" as const, amount: 50, inputAmount: 50, inputCurrency: "EUR", fxRate: 1, extraFee: 2 };
    const day = reapplyAgencyFeeToLines([meta, google], "google", 10);
    assert.equal(day.lines[0].agencyFeeAmount, 0);
    assert.equal(day.extraFee, 2 + 10.6);
  });

  it("com 0% retira a taxa", () => {
    const withFee = reapplyAgencyFeeToLines([google], "google", 10).lines;
    const day = reapplyAgencyFeeToLines(withFee, "google", 0);
    assert.equal(day.lines[0].agencyFeeAmount, 0);
    assert.equal(day.extraFee, 0);
  });
});
