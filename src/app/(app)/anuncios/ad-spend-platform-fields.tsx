"use client";

import {
  AD_PLATFORMS,
  AD_PLATFORM_LABELS,
  type AdPlatform,
} from "@/lib/ad-spend-platforms";
import { AdSpendCurrencySelect } from "./ad-spend-currency-select";
import { DecimalInput } from "@/components/decimal-input";

const inputCls =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent disabled:opacity-60";
const labelCls = "mb-1 block text-xs font-medium text-muted-foreground";
const compactInputCls =
  "w-full min-w-0 rounded-lg border border-border bg-background px-2 py-1.5 text-sm tabular-nums outline-none focus:border-accent disabled:opacity-60";

export type PlatformDefaults = Partial<
  Record<
    AdPlatform,
    {
      spend?: string;
      extraFee?: string;
      agencyPercent?: string;
    }
  >
>;

export function AdSpendPlatformFields({
  defaults = {},
  inputCurrency,
  disabled = false,
  compact = false,
  showZeroOption = false,
  apiLinkedPlatforms = [],
  lockedDate = false,
}: {
  defaults?: PlatformDefaults;
  inputCurrency?: string;
  disabled?: boolean;
  compact?: boolean;
  showZeroOption?: boolean;
  /** Plataformas com conta API — bloqueadas quando `lockedDate` (hoje). */
  apiLinkedPlatforms?: AdPlatform[];
  lockedDate?: boolean;
}) {
  const fieldCls = compact ? compactInputCls : inputCls;
  const apiSet = new Set(apiLinkedPlatforms);

  return (
    <div className="space-y-4">
      {showZeroOption && (
        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
          <input
            type="checkbox"
            name="explicitZero"
            value="1"
            disabled={disabled || (lockedDate && apiLinkedPlatforms.length > 0)}
            className="mt-0.5 h-4 w-4 rounded border-border"
          />
          <span>
            <span className="text-sm font-medium">
              Sem gasto neste dia (0€ em todas as plataformas)
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              Usa quando não correu ads em lado nenhum — o dia fica fechado a
              zero e deixa de aparecer em falta.
              {lockedDate && apiLinkedPlatforms.length > 0
                ? " Hoje as contas API sincronizam automaticamente — só podes marcar zero nas plataformas manuais."
                : ""}
            </span>
          </span>
        </label>
      )}
      {AD_PLATFORMS.map((platform) => {
        const d = defaults[platform];
        const apiLocked = lockedDate && apiSet.has(platform);
        const platformDisabled = disabled || apiLocked;
        return (
          <fieldset
            key={platform}
            className="rounded-lg border border-border bg-muted/20 p-3 sm:p-4"
          >
            <legend className="px-1 text-sm font-medium">
              {AD_PLATFORM_LABELS[platform]}
            </legend>
            {apiLocked && (
              <p className="mb-2 text-xs text-muted-foreground">
                Conta API ligada — o gasto de hoje sincroniza automaticamente
                (com fees). Preenche só plataformas sem API.
              </p>
            )}
            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className={labelCls}>Gasto em anúncios</label>
                <DecimalInput
                  name={`${platform}_spend`}
                  defaultValue={d?.spend ?? ""}
                  disabled={platformDisabled}
                  placeholder="0,00"
                  className={fieldCls}
                  data-sensitive
                />
              </div>
              <div>
                <label className={labelCls}>Valor fixo da agência</label>
                <DecimalInput
                  name={`${platform}_extraFee`}
                  defaultValue={d?.extraFee ?? ""}
                  disabled={platformDisabled}
                  placeholder="0,00"
                  className={fieldCls}
                  data-sensitive
                />
              </div>
              <div>
                <label className={labelCls}>Comissão da agência (%)</label>
                <div className="relative">
                  <DecimalInput
                    name={`${platform}_agencyPercent`}
                    defaultValue={d?.agencyPercent ?? ""}
                    disabled={platformDisabled}
                    placeholder="0"
                    className={`${fieldCls} pr-7`}
                    data-sensitive
                  />
                  <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                    %
                  </span>
                </div>
              </div>
            </div>
          </fieldset>
        );
      })}
      <div className="max-w-xs">
        <label className={labelCls}>Moeda dos valores acima</label>
        <AdSpendCurrencySelect
          defaultValue={inputCurrency ?? "USD"}
          disabled={disabled}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Preencha as plataformas usadas ou marque «Sem gasto (0€)». O valor fixo e
        a comissão da agência aplicam-se ao gasto de cada plataforma. Com a conta
        ligada, o gasto de hoje atualiza-se sozinho no Dashboard.
      </p>
    </div>
  );
}
