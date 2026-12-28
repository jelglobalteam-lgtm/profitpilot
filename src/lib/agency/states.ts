/**
 * O que cada loja autoriza a Agência a fazer. Os nomes são os do painel que a equipa já usa.
 * Sem base de dados, para se poder testar.
 */
export const AGENCY_STATES = ["scale_on", "maintain", "restricted", "pause", "kill"] as const;
export type AgencyState = (typeof AGENCY_STATES)[number];

type StateInfo = { label: string; help: string; raise: boolean; launch: boolean; judge: boolean; stopAll: boolean };

export const STATE_INFO: Record<AgencyState, StateInfo> = {
  scale_on: {
    label: "Scale on",
    help: "Pode subir orçamentos e lançar campanhas novas quando os números o justificam. É o estado normal.",
    raise: true,
    launch: true,
    judge: true,
    stopAll: false,
  },
  maintain: {
    label: "Maintain",
    help: "Não sobe orçamentos. As campanhas que perdem continuam a ser cortadas. Os criativos novos ainda saem, e essa campanha acrescenta algum gasto.",
    raise: false,
    launch: true,
    judge: true,
    stopAll: false,
  },
  restricted: {
    label: "Restricted",
    help: "Para quando o Google limita a conta. Não se decide nada até a restrição acabar. As campanhas ficam como estão.",
    raise: false,
    launch: false,
    judge: false,
    stopAll: false,
  },
  pause: {
    label: "Pause",
    help: "Pausa todas as campanhas da loja. Nada se apaga: ao voltar a Maintain ou Scale on, as campanhas que isto pausou voltam a ser propostas.",
    raise: false,
    launch: false,
    judge: false,
    stopAll: true,
  },
  kill: {
    label: "Kill",
    help: "Encerra a loja. Pausa todas as campanhas e deixa de trabalhar nela. Só o proprietário a pode reabrir.",
    raise: false,
    launch: false,
    judge: false,
    stopAll: true,
  },
};

export const isAgencyState = (v: unknown): v is AgencyState => AGENCY_STATES.includes(v as AgencyState);

/** Quem aperta não precisa de autorização; quem abre a porta a mais gasto, ou encerra a loja, tem de ser o proprietário. */
export function stateNeedsOwner(from: AgencyState, to: AgencyState): boolean {
  return to === "kill" || AGENCY_STATES.indexOf(to) < AGENCY_STATES.indexOf(from);
}

export const AGENCY_MODES = ["off", "simulate", "approve", "auto"] as const;
export type AgencyMode = (typeof AGENCY_MODES)[number];

export const MODE_INFO: Record<AgencyMode, { label: string; help: string }> = {
  off: { label: "Desligada", help: "Não lê nem decide nada nesta loja." },
  simulate: { label: "Simular", help: "Lê o Google e escreve o que faria. Não altera nada." },
  approve: { label: "Aprovar", help: "Propõe cada mudança e só a faz no Google depois do sim do proprietário." },
  auto: { label: "Automática", help: "Faz sozinha as mudanças no Google, dentro dos tetos definidos." },
};

export const isAgencyMode = (v: unknown): v is AgencyMode => AGENCY_MODES.includes(v as AgencyMode);
export const modeWrites = (m: AgencyMode) => m === "approve" || m === "auto";
