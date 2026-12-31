"use client";

import { useActionState, useState } from "react";
import { Sensitive } from "@/components/privacy-mode";
import type { WorkspaceMemberView } from "@/lib/members";
import { updateCollectionApprovalAction, type MemberActionState } from "./members-actions";

type Scope = "none" | "all" | "selected";
const LABEL: Record<Scope, string> = { none: "Não aprova", all: "Todas as lojas", selected: "Lojas específicas" };

/** Permissão «Aprovar coleções» de um membro. Só o proprietário a vê. */
export function CollectionApprovalEditor({ member, stores }: { member: WorkspaceMemberView; stores: Array<{ id: string; name: string }> }) {
  const current = member.collectionApproval;
  const initial: Scope = current === "all" ? "all" : current.length ? "selected" : "none";
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>(initial);
  const [picked, setPicked] = useState<string[]>(current === "all" ? [] : current);
  const [state, action, pending] = useActionState<MemberActionState, FormData>(updateCollectionApprovalAction, {});

  return (
    <div className="mt-1 text-xs">
      <span>Aprovar coleções: {LABEL[initial].toLowerCase()} </span>
      <button type="button" onClick={() => setOpen((o) => !o)} className="font-medium text-accent hover:underline">
        {open ? "Fechar" : "Mudar"}
      </button>
      {open && (
        <form action={action} className="mt-2 space-y-2 rounded-lg border border-border bg-background p-3">
          <input type="hidden" name="membershipId" value={member.membershipId} />
          <input type="hidden" name="storeIds" value={picked.join(",")} />
          <p>Pode aprovar sugestões, criativos, publicação e envio à agência.</p>
          {(["none", "all", "selected"] as const).map((s) => (
            <label key={s} className="flex items-center gap-2">
              <input type="radio" name="scope" value={s} checked={scope === s} onChange={() => setScope(s)} />
              {LABEL[s]}
            </label>
          ))}
          {scope === "selected" && (
            <div className="max-h-32 space-y-1 overflow-y-auto pl-4">
              {stores.map((s) => (
                <label key={s.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.includes(s.id)}
                    onChange={() => setPicked((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id]))}
                  />
                  <Sensitive>{s.name}</Sensitive>
                </label>
              ))}
            </div>
          )}
          {state.error && <p className="text-negative">{state.error}</p>}
          {state.ok && <p className="text-positive">Permissão guardada.</p>}
          <button
            type="submit"
            disabled={pending || (scope === "selected" && !picked.length)}
            className="rounded-lg bg-accent px-2.5 py-1 font-medium text-accent-foreground disabled:opacity-60"
          >
            {pending ? "…" : "Guardar"}
          </button>
        </form>
      )}
    </div>
  );
}
