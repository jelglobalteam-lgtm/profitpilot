/**
 * Filtro da reversão de uma decisão: repete tudo o que se leu. Se entretanto o email saiu, ou a devolução começou ou
 * mudou de estado, nada se reverte.
 */
export function revertFilter<D extends string, S extends string, K extends string>(c: { decision?: D | null; status: S; compensation?: { status: K } | null }) {
  return {
    decision: c.decision ?? null,
    status: c.status,
    "sendState.stage": { $ne: "a_enviar" },
    "compensation.status": c.compensation?.status ?? null,
  };
}
