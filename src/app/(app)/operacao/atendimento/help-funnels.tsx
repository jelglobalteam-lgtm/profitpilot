"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

type Mode = "auto" | "aprovacao" | "mia";
type Step = { n: string; title: string; text: string; mode?: Mode; time?: string };
type Funnel = { key: string; label: string; title: string; steps: Step[] };

/** Funis de resposta ao cliente (regras das rotinas, ficheiros 09 e 22 do projeto). Atualizar aqui quando as regras mudarem. */
const FUNNELS: Funnel[] = [
  {
    key: "cancelamento",
    label: "Cancelamento",
    title: "Cancelamento (nunca se aceita)",
    steps: [
      { n: "1", title: "1.ª resposta", text: "«Vamos verificar.»", mode: "aprovacao", time: "4 h após o email" },
      {
        n: "2",
        title: "2.ª resposta",
        text: "«A encomenda já foi processada e não é possível cancelar. Pode devolver em 30 dias depois de a receber.» Usa-se mesmo sem expedição; junta-se o link de rastreio da loja se já houver. Com mais de 24 h de atraso, começa por pedir desculpa pela demora.",
        mode: "auto",
        time: "2 h 30 após a 1.ª",
      },
      { n: "3", title: "Cliente insiste", text: "Mantém que não é possível cancelar e oferece o código 20RIVA (20%) para a próxima compra.", mode: "aprovacao" },
      {
        n: "!",
        title: "Pede troca de cor ou tamanho em vez de cancelar",
        text: "Pergunta-se sempre a cor ou o tamanho que quer e diz-se que vamos verificar se é possível. Se a troca for feita, não se comunica ao cliente: se dissemos que não era possível cancelar, também não faz sentido dizer que conseguimos trocar. O cliente recebe simplesmente o artigo certo. Se a troca não for possível, recebe só a 2.ª resposta, sem falar da troca.",
      },
      { n: "!", title: "2.º artigo AfterSell comprado por engano", text: "Segue igual: nunca se cancela, nem antes da expedição." },
    ],
  },
  {
    key: "devolucao",
    label: "Devolução",
    title: "Devolução e reembolso (funil)",
    steps: [
      {
        n: "0",
        title: "Perceber o problema",
        text: "Pede fotografias do artigo fora da embalagem e o motivo, sem oferta nem morada. Tamanho: vai também a tabela de medidas. Artigo errado ou danificado: quem decide é o Emanuel, depois de ver as fotografias.",
        mode: "aprovacao",
      },
      {
        n: "1",
        title: "Passo 1",
        text: "Reembolso parcial de 10% ou crédito de loja de 50%, à escolha, e fica com o artigo. Explica o trabalho de devolver: reembalar, envio internacional com rastreio pago pelo cliente, guardar o comprovativo e esperar.",
        mode: "aprovacao",
      },
      {
        n: "2",
        title: "Passo 2: recusa ou insiste em devolver",
        text: "Mesma oferta: «é o máximo que podemos oferecer». Dá a morada de devolução, 30 dias, envio pago pelo cliente e «reembolso na totalidade» depois de recebido (nunca «100%»).",
        mode: "aprovacao",
      },
      {
        n: "3",
        title: "Passo 3: volta a recusar",
        text: "Não sobe. Mantém as duas opções (10% ou 50%), curto e cordial.",
        mode: "aprovacao",
      },
      {
        n: "4",
        title: "Passo 4: recusa o passo 3",
        text: "Reembolso parcial de 20% ou crédito de loja de 75%, à escolha, e fica com o artigo. Se recusar também, mantém-se e qualquer outro valor decide o Emanuel.",
        mode: "aprovacao",
      },
      {
        n: "!",
        title: "Ameaça de chargeback ou de contestar o pagamento (banco, cartão, PayPal)",
        text: "Sinal de perigo no caso (⚠ Ameaça de chargeback), separado do vermelho. Não muda o passo do funil nem se reembolsa por fora: regista-se tudo com datas e vê-se se já há disputa aberta.",
      },
    ],
  },
  {
    key: "troca-antes",
    label: "Troca antes de receber",
    title: "Troca de cor ou tamanho antes de receber",
    steps: [
      { n: "1", title: "Falta informação", text: "Email curto a pedir só o que falta (cor, tamanho).", mode: "auto" },
      {
        n: "2",
        title: "Ainda por pagar na PrimeFlow",
        text: "Sem pagamento nosso e sem rastreio (ícone vermelho «€» na lista de pedidos): a rotina troca no Shopify (mesmo preço, sem avisar o cliente), carrega em «Atualizar do Shopify», confirma a parte nova e cancela a parte antiga se ainda estiver ativa. Nunca cancela nada pago.",
        mode: "auto",
      },
      { n: "3", title: "Já paga, com ou sem rastreio", text: "Pedido à Mia no grupo, com a parte e a ligação da variante; ela altera à mão. Já não se abrem Solicitações especiais.", mode: "mia" },
      { n: "4", title: "Preço diferente", text: "Outro artigo com outro preço de venda, ou custo maior: decide o Emanuel.", mode: "aprovacao" },
      { n: "5", title: "Resposta ao cliente", text: "Troca feita por nós: confirma a alteração. Pedida à Mia: «tomámos nota, estamos a verificar» e depois o resultado logo que se saiba, sem prometer.", mode: "aprovacao" },
      { n: "!", title: "Validação do chefe", text: "Cada troca fica registada no separador Alterações; a rotina chefe confere de hora a hora o Shopify e a PrimeFlow e avisa se algo não ficou bem." },
    ],
  },
  {
    key: "troca-depois",
    label: "Troca depois de receber",
    title: "Troca de tamanho depois de receber",
    steps: [
      { n: "1", title: "Oferta", text: "Mesmo artigo no tamanho que pretende; fica com o que recebeu e paga o «custo de envio» (custo na PrimeFlow mais 5 € na UE).", mode: "aprovacao" },
      { n: "2", title: "Cliente aceita", text: "A rotina cria a encomenda provisória no Shopify com esse valor.", mode: "auto" },
      { n: "3", title: "Ligação de pagamento", text: "Email com a ligação para pagar.", mode: "aprovacao" },
    ],
  },
  {
    key: "entrega",
    label: "Entrega",
    title: "Onde está a encomenda / não recebi",
    steps: [
      { n: "1", title: "Dentro dos limites", text: "Último evento com a data e o link de rastreio da loja.", mode: "aprovacao" },
      {
        n: "!",
        title: "Data de expedição",
        text: "Só se diz em que dia foi expedida se foi nos 3 primeiros dias depois da encomenda. Se foi mais tarde, diz-se só que já foi expedida, com o rastreio e o link.",
      },
      {
        n: "2",
        title: "Parado além dos limites",
        text: "Informação recebida há mais de 5 dias, em trânsito parado há mais de 8, saiu para entrega há mais de 2. «Estamos a verificar com o transportador», com o link do 17track, e pedido à Mia.",
        mode: "aprovacao",
      },
      { n: "3", title: "Atraso além de 15 dias", text: "Começa por reconhecer o atraso, sem culpar ninguém, e junta o código 20RIVA.", mode: "aprovacao" },
      {
        n: "4",
        title: "Diz entregue e não recebeu",
        text: "Ao cliente: verificar vizinhos, portaria e caixa do correio; estamos a verificar. À Mia, no grupo: pedir o comprovativo de entrega ao transportador. Caso vermelho, decide o Emanuel.",
        mode: "aprovacao",
      },
      { n: "5", title: "Tentativa falhada ou para levantar", text: "Contacto do transportador da última milha e onde levantar.", mode: "aprovacao" },
    ],
  },
  {
    key: "morada",
    label: "Morada",
    title: "Alteração de morada",
    steps: [
      { n: "1", title: "Ajuste na PrimeFlow", text: "Morada exatamente como o cliente a escreveu, conferida depois pelo chefe. Se não der, pedido à Mia.", mode: "auto" },
      {
        n: "2",
        title: "Confirmação ao cliente",
        text: "«A morada de entrega foi atualizada para…» ou, se foi para a Mia, «tomámos nota e estamos a verificar».",
        mode: "aprovacao",
        time: "1 h após o ajuste",
      },
    ],
  },
  {
    key: "seguimento",
    label: "Seguimento",
    title: "Seguimento de todos os «vamos verificar»",
    steps: [
      { n: "1", title: "Resposta já conhecida", text: "Cancelamento 2 h 30; morada ou entrega 1 h; cobrança em duplicado, trocas e outros 2 h.", mode: "aprovacao" },
      { n: "2", title: "Depende da Mia ou da PrimeFlow", text: "Proposta logo que chegue a resposta definitiva. Sem resposta em 48 h: aviso no topo do resumo.", mode: "aprovacao" },
    ],
  },
];

const MODE: Record<Mode, { label: string; cls: string }> = {
  auto: { label: "Automático", cls: "bg-accent/10 text-accent" },
  aprovacao: { label: "Aprovação do Emanuel", cls: "bg-warning/10 text-warning" },
  mia: { label: "O Emanuel envia à Mia", cls: "bg-muted text-muted-foreground" },
};

export function HelpFunnels({ onClose }: { onClose: () => void }) {
  const [only, setOnly] = useState<string>("todos");
  const shown = FUNNELS.filter((f) => only === "todos" || f.key === only);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Ajuda: como respondemos aos clientes</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Responder ao cliente em 4 h (limite 6 h). Fecho automático depois de 10 dias de silêncio, se nada estiver pendente do nosso lado.
          </p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg border border-border px-3 py-1 text-sm hover:bg-muted">
          Fechar
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {[{ key: "todos", label: "Todos" }, ...FUNNELS].map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setOnly(f.key)}
            className={cn(
              "rounded-lg border px-3 py-1 text-xs font-medium",
              only === f.key ? "border-accent bg-accent/10 text-accent" : "border-border text-muted-foreground hover:bg-muted",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {shown.map((f) => (
          <div key={f.key} className="rounded-lg border border-border p-3">
            <p className="text-sm font-medium">{f.title}</p>
            <div className="mt-2 divide-y divide-border">
              {f.steps.map((s, i) => (
                <div key={i} className="flex gap-3 py-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] text-muted-foreground">{s.n}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{s.title}</p>
                    <p className="text-xs leading-relaxed text-muted-foreground">{s.text}</p>
                    {(s.mode || s.time) && (
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {s.mode && <span className={cn("rounded px-2 py-0.5 text-[11px]", MODE[s.mode].cls)}>{MODE[s.mode].label}</span>}
                        {s.time && <span className="rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{s.time}</span>}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
