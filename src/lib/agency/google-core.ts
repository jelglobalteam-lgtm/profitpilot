import { COUNTRIES, imageSlot, type CountryCode, type ImageSlot } from "@/lib/agency/launch-core";

/**
 * Pedidos à Google Ads API (googleAds:mutate, v23), sem rede, para se poderem testar.
 * Campos conferidos no esquema oficial: https://googleads.googleapis.com/$discovery/rest?version=v23
 */
export type MutateOperation = Record<string, unknown>;

export const toMicros = (amount: number) => String(Math.round(amount * 100) * 10_000);
export const fromMicros = (v: unknown): number | null => {
  const n = Number(v);
  return v === undefined || v === null || v === "" || !Number.isFinite(n) ? null : n / 1_000_000;
};

const digits = (v: string) => {
  const d = v.replace(/-/g, "");
  if (!/^\d+$/.test(d)) throw new Error("Identificador do Google inválido.");
  return d;
};
export const campaignResource = (customerId: string, campaignId: string) => `customers/${digits(customerId)}/campaigns/${digits(campaignId)}`;

export function budgetOperation(customerId: string, budgetResource: string, amount: number): MutateOperation {
  if (!budgetResource.startsWith(`customers/${digits(customerId)}/campaignBudgets/`)) throw new Error("O orçamento não é desta conta.");
  if (!(amount > 0)) throw new Error("Orçamento inválido.");
  return { campaignBudgetOperation: { update: { resourceName: budgetResource, amountMicros: toMicros(amount) }, updateMask: "amountMicros" } };
}

export function statusOperation(customerId: string, campaignId: string, status: "ENABLED" | "PAUSED"): MutateOperation {
  return { campaignOperation: { update: { resourceName: campaignResource(customerId, campaignId), status }, updateMask: "status" } };
}

export const imageOperation = (name: string, base64: string): MutateOperation => ({
  assetOperation: { create: { name, type: "IMAGE", imageAsset: { data: base64 } } },
});

export type DemandGenInput = {
  customerId: string;
  name: string;
  dailyBudget: number;
  countries: CountryCode[];
  finalUrl: string;
  businessName: string;
  headlines: string[];
  descriptions: string[];
  /** Imagens já criadas na conta. */
  images: { asset: string; width: number; height: number }[];
  logo: string;
};

/** Uma campanha Demand Gen por coleção. Nasce sempre em pausa e tudo num só pedido: ou se cria inteira ou não se cria nada. */
export function demandGenOperations(i: DemandGenInput): MutateOperation[] {
  const c = `customers/${digits(i.customerId)}`;
  const budget = `${c}/campaignBudgets/-1`;
  const campaign = `${c}/campaigns/-2`;
  const adGroup = `${c}/adGroups/-3`;
  const slots: Partial<Record<ImageSlot, { asset: string }[]>> = {};
  for (const img of i.images) {
    const slot = imageSlot(img.width, img.height);
    if (!slot) throw new Error("Há uma imagem com uma medida que o Google não aceita.");
    (slots[slot] ??= []).push({ asset: img.asset });
  }
  const criterion = (o: object): MutateOperation => ({ adGroupCriterionOperation: { create: { adGroup, status: "ENABLED", ...o } } });
  const languages = [...new Set(i.countries.flatMap((k) => COUNTRIES[k].languages))];
  const text = (list: string[]) => list.map((t) => t.trim()).filter(Boolean).map((t) => ({ text: t }));
  return [
    { campaignBudgetOperation: { create: { resourceName: budget, name: i.name, amountMicros: toMicros(i.dailyBudget), deliveryMethod: "STANDARD", explicitlyShared: false } } },
    {
      campaignOperation: {
        create: {
          resourceName: campaign,
          name: i.name,
          status: "PAUSED",
          advertisingChannelType: "DEMAND_GEN",
          campaignBudget: budget,
          maximizeConversions: {},
          containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
        },
      },
    },
    { adGroupOperation: { create: { resourceName: adGroup, name: i.name, campaign, status: "ENABLED" } } },
    ...i.countries.map((k) => criterion({ location: { geoTargetConstant: `geoTargetConstants/${COUNTRIES[k].geo}` } })),
    ...languages.map((l) => criterion({ language: { languageConstant: `languageConstants/${l}` } })),
    {
      adGroupAdOperation: {
        create: {
          adGroup,
          status: "ENABLED",
          ad: {
            name: i.name,
            finalUrls: [i.finalUrl],
            demandGenMultiAssetAd: {
              ...slots,
              logoImages: [{ asset: i.logo }],
              headlines: text(i.headlines),
              descriptions: text(i.descriptions),
              businessName: i.businessName.trim(),
            },
          },
        },
      },
    },
  ];
}

export type MutateResponse = { mutateOperationResponses?: Record<string, { resourceName?: string } | undefined>[] };
export const resultResource = (r: MutateResponse, key: "campaignResult" | "assetResult"): string[] =>
  (r.mutateOperationResponses ?? []).map((x) => x[key]?.resourceName).filter((x): x is string => Boolean(x));
