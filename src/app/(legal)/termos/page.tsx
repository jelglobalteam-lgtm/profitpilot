import type { Metadata } from "next";

export const metadata: Metadata = { title: "Termos de Utilização · ProfitPilot" };

export default function TermosPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-4 py-10 text-sm leading-relaxed">
      <h1 className="text-2xl font-semibold">Termos de Utilização</h1>
      <p className="text-muted-foreground">Última atualização: dezembro de 2026</p>
      <p>
        O ProfitPilot é uma ferramenta interna da equipa JEL para acompanhar vendas, custos e anúncios das suas lojas.
        O acesso é só por convite e cada membro é responsável pela sua conta.
      </p>
      <p>
        Os números apresentados dependem dos dados das plataformas ligadas (Shopify, Google Ads e outras) e podem ter
        atrasos ou diferenças em relação a essas plataformas.
      </p>
      <p>
        Ao ligar uma conta externa, autoriza o ProfitPilot a ler os dados necessários, como descrito na{" "}
        <a href="/privacidade" className="underline">
          Política de Privacidade
        </a>
        . Pode remover essa ligação a qualquer momento.
      </p>
      <p>Contacto: jel.globalteam@gmail.com</p>
    </main>
  );
}
