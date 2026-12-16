import type { Metadata } from "next";

export const metadata: Metadata = { title: "Política de Privacidade · ProfitPilot" };

export default function PrivacidadePage() {
  return (
    <main className="mx-auto max-w-2xl space-y-4 px-4 py-10 text-sm leading-relaxed">
      <h1 className="text-2xl font-semibold">Política de Privacidade</h1>
      <p className="text-muted-foreground">Última atualização: dezembro de 2026</p>
      <p>
        O ProfitPilot é uma ferramenta interna de gestão das lojas online da equipa JEL. Só é usada por membros
        convidados da equipa.
      </p>
      <h2 className="pt-2 text-lg font-semibold">Que dados usamos</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Email e nome da conta, para iniciar sessão.</li>
        <li>
          Dados das lojas Shopify ligadas (encomendas, produtos, custos), para calcular faturação e lucro.
        </li>
        <li>
          Com a sua autorização Google, o gasto e as métricas das campanhas das contas Google Ads que escolher. O
          acesso serve só para ler estes números; o ProfitPilot não cria nem altera campanhas.
        </li>
      </ul>
      <h2 className="pt-2 text-lg font-semibold">Como guardamos e partilhamos</h2>
      <p>
        Os dados ficam numa base de dados privada, acessível apenas à equipa. Não vendemos nem partilhamos dados com
        terceiros, nem os usamos para publicidade. O uso de dados recebidos das APIs Google cumpre a Google API Services
        User Data Policy, incluindo os requisitos de uso limitado.
      </p>
      <h2 className="pt-2 text-lg font-semibold">Remover o acesso</h2>
      <p>
        Pode remover a ligação a qualquer momento em Definições → Integrações no ProfitPilot, ou em
        myaccount.google.com/permissions. Para pedir a eliminação dos seus dados, escreva para
        jel.globalteam@gmail.com.
      </p>
    </main>
  );
}
