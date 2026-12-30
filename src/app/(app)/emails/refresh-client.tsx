"use client";

import { refreshEmailsAction } from "@/app/(app)/emails/actions";
import { Result, secondary, useAction } from "@/app/(app)/agencia/ui";

export function RefreshEmails({ storeId, storeName }: { storeId: string; storeName: string }) {
  const { pending, result, run } = useAction();
  return (
    <div className="space-y-2">
      <button type="button" disabled={pending} onClick={() => run(() => refreshEmailsAction(storeId))} className={secondary}>
        {pending ? "A ler na Shopify…" : "Atualizar agora"}
        <span className="sr-only">: {storeName}</span>
      </button>
      <Result result={result} />
    </div>
  );
}
