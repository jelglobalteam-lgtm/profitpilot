/**
 * O que a app e as tarefas do Claude fazem sozinhas (página Automações, pedido do Emanuel, 23/12/2026):
 * lista, horários, próxima vez e o que cada botão «Parar» trava. Sem base de dados, para se poder testar.
 */
import { toolRunsWhilePaused, type PauseState } from "@/lib/automation-pause-core";

type Zone = "Europe/Lisbon" | "UTC";
export type Schedule =
  | { kind: "horas"; times: string[]; tz: Zone; /** 0 = domingo; sem isto, todos os dias. */ weekday?: number | number[] }
  | { kind: "hora_a_hora"; minute: number }
  /** De 15 em 15 minutos, com a leitura do WhatsApp. */
  | { kind: "ponte" }
  /** Só quando acontece alguma coisa: não tem hora marcada. */
  | { kind: "quando"; when: string };

/** O que um «Parar» trava e o que continua. withAll: o «Parar tudo» também o trava. */
export type Stop = { withAll: boolean; stops: string; keeps: string; /** O que acontece ao retomar. */ resume: string };

/** O que pode lançar uma tarefa sem ser a hora. */
export type LaunchSource = "mia";

export type Routine = {
  key: string;
  group: string;
  label: string;
  does: string;
  /** O que se conta em «com sucesso». */
  unit: string;
  every: string;
  schedule: Schedule;
  /** null = não se para aqui; noStop diz porquê e onde se faz. */
  stop: Stop | null;
  noStop?: { text: string; href: string; link: string };
  /** De onde vêm os números: dados do próprio trabalho, registo de execuções da app, ou nenhum. */
  source: "dados" | "registo" | "nenhuma";
  /** A tarefa só deixa gravado que acabou: um erro não se sabe. */
  noErrors?: boolean;
  /** Atraso normal antes de se dizer que não correu. */
  graceMin?: number;
  /** Há uma tarefa do Claude por trás: a app pode passar a lançá-la, e então parada não arranca nem gasta uso. */
  claudeTask?: boolean;
  /** A tarefa não tem horário em lado nenhum: a app lança-a quando esta fonte diz que há trabalho (EVENTS em automation-launch.ts). */
  onEvent?: { source: LaunchSource; /** Completa «Arranca quando…». */ when: string };
  /** Horário quando é a app a lançar, se for diferente do marcado no Claude. */
  launchSchedule?: Schedule;
  launchEvery?: string;
  /**
   * Nas horas de launchSchedule a app só lança se vir trabalho (WORK em routine-work.ts). `inClaude` é a execução certa do dia, que
   * continua marcada no próprio Claude: corre mesmo que a app ou a chave falhem. null = não há nenhuma.
   */
  ifWork?: { inClaude: { schedule: Schedule; text: string } | null };
  /** Nas tarefas que só se podem parar aqui quando é a app a lançá-las. */
  launchStop?: Stop;
};

export const CLAUDE_ROUTINES_URL = "https://claude.ai/code/routines";
const WAKES = "A tarefa do Claude continua a acordar à hora marcada, vê que está parada e termina: gasta algum uso.";
const NO_START = "A tarefa do Claude não arranca, por isso não gasta uso.";
const QUEUED = "O que já estiver aprovado fica guardado na fila.";
const ASK_AGAIN = "As mensagens que ficaram na fila voltam a pedir o seu sim: nada sai de rajada.";
const DROPPED = "As mensagens que ficaram na fila são canceladas, porque já passaram.";
const NEXT_TIME = "Volta a correr na próxima vez marcada.";
/** Dia em que se viu no Claude que estas tarefas estão ligadas. Atualizar sempre que se confirmar outra vez. */
export const CLOUD_CHECKED = "25/12";
const IN_CLAUDE = { text: "Só se para no Claude: a app não consegue desligar esta tarefa.", href: CLAUDE_ROUTINES_URL, link: "Abrir as tarefas no Claude" };
const lisbon = (...times: string[]): Schedule => ({ kind: "horas", times, tz: "Europe/Lisbon" });

const G = { clientes: "Clientes", mia: "Mia e PrimeFlow", equipa: "Grupo da equipa", lojas: "Lojas e dados", claude: "Tarefas do Claude" };

/** "8:05" em vez de "08:05". */
const spoken = (time: string) => time.replace(/^0/, "");
const listed = (times: string[]) => times.map(spoken).join(", ").replace(/, ([^,]*)$/, " e $1");
/** A primeira hora do dia fica certa no Claude; nas outras, a app só lança com trabalho por fazer. */
const onlyWithWork = (times: string[]): Pick<Routine, "launchSchedule" | "launchEvery" | "ifWork"> => ({
  launchSchedule: lisbon(...times.slice(1)),
  launchEvery: `Todos os dias às ${spoken(times[0])}. Também às ${listed(times.slice(1))}, se houver trabalho`,
  ifWork: { inClaude: { schedule: lisbon(times[0]), text: spoken(times[0]) } },
});

const mailbox = (store: string, label: string, times: string[], every: string): Routine => ({
  key: `caixa_${store}`,
  group: G.clientes,
  label: `Emails recebidos: ${label}`,
  does: `Lê os emails que chegaram à ${label}, abre ou atualiza os casos e prepara as respostas para aprovar.`,
  unit: "leituras",
  every,
  schedule: lisbon(...times),
  ...onlyWithWork(times),
  source: "registo",
  graceMin: 90,
  claudeTask: true,
  stop: {
    withAll: false,
    resume: NEXT_TIME,
    stops:
      `A leitura da caixa de entrada da ${label}, também para o Chefe. Deixa de haver casos novos e respostas novas para aprovar desta loja.` +
      (store === "rivasylt" ? " É também esta tarefa que interpreta as respostas da Mia, de todas as lojas, e vigia o saldo da PrimeFlow: isso para também." : ""),
    keeps: `Os emails continuam a chegar à caixa e as respostas já aprovadas continuam a sair. ${WAKES}`,
  },
});

/** Duas, para uma resposta aprovada à tarde não esperar pelo dia seguinte se a app falhar. */
const SEND_CERTAIN = ["09:35", "17:35"];
const SEND_HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:35`);
const VALIDATION = ["08:30", "10:30", "16:30", "18:30"];
const LAURA = ["11:00", "15:30"];

const claude = (key: string, label: string, does: string, schedule: Schedule, every: string, stops: string, source: Routine["source"] = "nenhuma"): Routine => ({
  key,
  group: G.claude,
  label,
  does,
  unit: "execuções",
  every,
  schedule,
  source,
  graceMin: 90,
  noErrors: true,
  stop: null,
  noStop: IN_CLAUDE,
  claudeTask: true,
  launchStop: { withAll: true, stops, keeps: "As outras tarefas do Claude continuam.", resume: NEXT_TIME },
});

const claudeNoDeadline = (...a: Parameters<typeof claude>): Routine => ({ ...claude(...a), graceMin: undefined });

const lauraNotice = (key: string, label: string, time: string, stops: string): Routine => ({
  ...claude(key, label, "Lembra a Laura das cotações por aceitar, no grupo da equipa.", lisbon(time), `Todos os dias às ${spoken(time)}`, `${stops} As cotações por aceitar ficam sem ele.`),
  launchSchedule: lisbon(time),
  launchEvery: `Todos os dias às ${spoken(time)}, se houver cotações por aceitar que atrasem uma encomenda`,
  ifWork: { inClaude: null },
});

/** As horas das tarefas do Claude são as marcadas a 25/12/2026 (a Essenza Vera e a Monique, a 26/12; a RivaSylt, a 29/12): a app não as consegue ler. */
export const ROUTINES: Routine[] = [
  {
    key: "emails_envio",
    group: G.clientes,
    label: "Envio de emails aos clientes",
    does: "Envia as respostas que aprovou e as dos templates que pôs a seguir sozinhos.",
    unit: "emails enviados",
    every: "De hora a hora, aos 35 minutos",
    schedule: { kind: "hora_a_hora", minute: 35 },
    launchSchedule: lisbon(...SEND_HOURS.filter((t) => !SEND_CERTAIN.includes(t))),
    launchEvery: `Todos os dias às ${listed(SEND_CERTAIN)}. Nas outras horas, aos 35 minutos, se houver emails para enviar`,
    ifWork: { inClaude: { schedule: lisbon(...SEND_CERTAIN), text: listed(SEND_CERTAIN) } },
    source: "dados",
    graceMin: 45,
    claudeTask: true,
    stop: {
      withAll: true,
      resume: "Os emails aprovados entretanto são verificados outra vez, com a encomenda, antes de sair.",
      stops: "O envio de todos os emails aos clientes, das quatro lojas.",
      keeps: `Pode continuar a aprovar respostas: ficam guardadas e são verificadas outra vez antes de sair. ${WAKES}`,
    },
  },
  mailbox("rivasylt", "RivaSylt", ["08:05", "10:05", "14:05", "18:05", "22:05"], "Todos os dias às 8:05, 10:05, 14:05, 18:05 e 22:05"),
  mailbox("essenza-vera", "Essenza Vera", ["09:50", "17:50"], "Todos os dias às 9:50 e às 17:50"),
  mailbox("monique-amsterdam", "Monique Amsterdam", ["09:50", "17:50"], "Todos os dias às 9:50 e às 17:50"),
  mailbox("marlow-and-co", "Marlow & Co", ["09:50", "17:50"], "Todos os dias às 9:50 e às 17:50"),
  {
    key: "compensacoes",
    group: G.clientes,
    label: "Reembolsos e créditos",
    does: "Faz no Shopify os reembolsos, créditos e cancelamentos cujo valor já confirmou.",
    unit: "reembolsos e créditos feitos",
    every: "Todos os dias, na tarefa diária do atendimento",
    schedule: { kind: "horas", times: ["07:47"], tz: "UTC" },
    source: "dados",
    stop: {
      withAll: true,
      resume: "Os valores já confirmados são feitos na próxima tarefa diária.",
      stops: "Todos os reembolsos, créditos e cancelamentos feitos pela app.",
      keeps: "Pode continuar a confirmar valores: ficam à espera. O que fizer à mão no Shopify não é travado.",
    },
  },
  {
    key: "mia",
    group: G.mia,
    label: "Mensagens para a Mia",
    does: "Leva ao grupo da Mia as mensagens que aprovou e os pedidos para juntar partes de uma encomenda.",
    unit: "mensagens enviadas",
    every: "Na leitura do WhatsApp, quando há mensagens prontas",
    schedule: { kind: "ponte" },
    source: "dados",
    stop: { withAll: true, resume: ASK_AGAIN, stops: "As mensagens para o grupo da Mia, exceto a lista diária, que tem o seu botão.", keeps: `A conversa da Mia continua a ser lida. ${QUEUED}` },
  },
  {
    key: "mia_lista",
    group: G.mia,
    label: "Lista diária para a Mia",
    does: "Todas as noites, antes da hora limite da Mia, lê na PrimeFlow tudo o que a RivaSylt tem pago e por enviar e manda-lhe a lista, sem precisar do seu sim. Deixa de fora as encomendas em que ela espera que se escolha o artigo e diz à equipa quais são. Se não conseguir, avisa o grupo da equipa.",
    unit: "listas prontas a enviar",
    every: "Todas as noites às 3:00 (4:00 no verão)",
    schedule: { kind: "horas", times: ["03:00"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: true, resume: `${NEXT_TIME} ${ASK_AGAIN}`, stops: "A lista diária: a Mia só trata o que lá está, por isso tem de a enviar à mão.", keeps: `As outras mensagens para a Mia continuam. ${QUEUED}` },
  },
  {
    key: "mia_mensagens",
    group: G.mia,
    label: "Tratar as mensagens da Mia",
    does: "Vê a cada leitura do WhatsApp se há mensagens novas da Mia e acorda o Claude quando ela faz uma pausa de cerca de 45 minutos, para as tratar todas juntas. Se ela não parar de escrever, trata-as cerca de hora e meia depois de a app ler a primeira. O que chegar entre as 23:00 e as 7:00 é tratado de uma só vez a partir das 7:00. Sem mensagens novas, nada corre.",
    unit: "arranques",
    every: "Quando a Mia escreve e faz uma pausa; o que escrever de noite, às 7:00",
    schedule: { kind: "quando", when: "Quando a Mia escrever" },
    source: "nenhuma",
    claudeTask: true,
    onEvent: { source: "mia", when: "a Mia escreve e faz uma pausa" },
    stop: {
      withAll: true,
      resume: "As mensagens que ainda estiverem por tratar são tratadas a seguir, quando a Mia fizer uma pausa, ou às 7:00 se tiverem chegado de noite.",
      stops: "O tratamento das mensagens da Mia pouco depois de chegarem.",
      keeps: `O grupo continua a ser lido e a tarefa dos emails da RivaSylt continua a ver o que a Mia escreve, sempre que corre. ${NO_START}`,
    },
  },
  {
    key: "primeflow_grupo",
    group: G.mia,
    label: "Mensagens para o grupo da PrimeFlow",
    does: "Leva ao grupo da PrimeFlow os pedidos de ajuda que aprovou.",
    unit: "mensagens enviadas",
    every: "Na leitura do WhatsApp, quando há mensagens prontas",
    schedule: { kind: "ponte" },
    source: "dados",
    stop: { withAll: true, resume: ASK_AGAIN, stops: "As mensagens para o grupo da PrimeFlow.", keeps: QUEUED },
  },
  {
    key: "primeflow_escrita",
    group: G.mia,
    label: "Pedidos feitos na PrimeFlow",
    does: "Corrige moradas, pede cotações e abre pedidos especiais e disputas no site da PrimeFlow.",
    unit: "pedidos feitos",
    every: "Quando uma tarefa precisa",
    schedule: { kind: "quando", when: "Quando uma tarefa precisar" },
    source: "registo",
    stop: { withAll: true, resume: "As tarefas voltam a poder fazer pedidos. Os que falharam entretanto não se repetem sozinhos.", stops: "Todos os pedidos e correções feitos pela app na PrimeFlow.", keeps: "A consulta de encomendas, cotações e saldos continua." },
  },
  {
    key: "primeflow_leitura",
    group: G.mia,
    label: "Consulta da PrimeFlow",
    does: "Vê os pacotes por encomenda, os reenvios e as disputas à espera de resposta.",
    unit: "consultas",
    every: "Disputas de hora a hora; pacotes e reenvios de 6 em 6 horas",
    schedule: { kind: "ponte" },
    source: "registo",
    graceMin: 120,
    stop: { withAll: false, resume: "Volta a consultar na próxima leitura do WhatsApp.", stops: "Os avisos de taxas a dobrar, reenvios cobrados e disputas deixam de ser atualizados.", keeps: "As consultas pedidas pelas tarefas do Claude continuam." },
  },
  {
    key: "equipa_avisos",
    group: G.equipa,
    label: "Avisos no grupo da equipa",
    does: "Envia ao grupo Chefe JEL os avisos, o resumo do dia e a confirmação das tarefas criadas.",
    unit: "mensagens enviadas",
    every: "Na leitura do WhatsApp, quando há mensagens prontas. O aviso de mensagens por aprovar só sai das 8:00 às 23:00",
    schedule: { kind: "ponte" },
    source: "dados",
    stop: { withAll: true, resume: DROPPED, stops: "Os avisos e o resumo diário no grupo da equipa.", keeps: "Os lembretes e as respostas têm o seu botão." },
  },
  {
    key: "equipa_lembretes",
    group: G.equipa,
    label: "Lembretes diários",
    does: "Lembra as tarefas de cada pessoa e os casos por decidir. O aviso da próxima coleção está suspenso.",
    unit: "lembretes enviados",
    every: "Todos os dias, a partir das 9:00",
    schedule: lisbon("09:00"),
    source: "dados",
    stop: { withAll: true, resume: DROPPED, stops: "Os lembretes no grupo da equipa.", keeps: "As tarefas continuam na app, em Operação, Tarefas." },
  },
  {
    key: "equipa_ber",
    group: G.equipa,
    label: "Aviso de preços com BER alto",
    does: "Procura os produtos vendidos nos últimos 7 dias com BER acima de 2 e diz ao grupo da equipa quantos são, com a ligação para a tabela. Não muda preços.",
    unit: "verificações",
    every: "Todos os dias às 8:30 (9:30 no verão)",
    schedule: { kind: "horas", times: ["08:30"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: true, resume: DROPPED, stops: "O aviso dos produtos com BER acima de 2 no grupo da equipa.", keeps: "A tabela de preços e a Análise BER continuam iguais. Os outros avisos do grupo têm o seu botão." },
  },
  {
    key: "equipa_respostas",
    group: G.equipa,
    label: "Respostas a quem escreve no grupo",
    does: "Acorda o Claude quando alguém faz um pedido no grupo da equipa e envia a resposta.",
    unit: "respostas enviadas",
    every: "Quando alguém escreve ao Chefe no grupo",
    schedule: { kind: "quando", when: "Quando alguém escrever" },
    source: "dados",
    stop: { withAll: true, resume: "Os pedidos das últimas 24 horas que ficaram por responder voltam a ser avaliados.", stops: "As respostas no grupo. O Claude deixa de ser acordado, por isso também não gasta uso.", keeps: "Os pedidos ficam registados e são tratados depois de retomar." },
  },
  {
    key: "ponte",
    group: G.equipa,
    label: "Leitura do WhatsApp",
    does: "Lê os grupos ligados, guarda faturas e documentos, prepara para aprovar os pedidos à Mia sobre faturas erradas e leva as mensagens prontas a sair.",
    unit: "leituras",
    every: "De 15 em 15 minutos",
    schedule: { kind: "ponte" },
    source: "registo",
    graceMin: 45,
    stop: {
      withAll: false,
      stops:
        "A leitura dos grupos e todas as mensagens de WhatsApp: Mia, PrimeFlow e equipa. As tarefas do Claude ficam sem ver o que se escreve. Param também a consulta da PrimeFlow e a contagem das execuções do Claude nesta página.",
      keeps: "O WhatsApp do telemóvel funciona como sempre.",
      resume:
        "Lê o que se escreveu entretanto, até 14 dias. Pedidos no grupo da equipa com mais de 24 horas já não têm resposta. As mensagens para a Mia e a PrimeFlow que ficaram na fila voltam a pedir o seu sim; as da equipa são canceladas.",
    },
  },
  {
    key: "shopify_escrita",
    group: G.lojas,
    label: "Alterações nas lojas",
    does: "Alterações no Shopify feitas pelas tarefas do Claude: produtos, coleções, tema e moradas de encomendas. De noite, a app fecha também a linha da proteção de envio nas encomendas já enviadas, nas lojas que deram essa permissão.",
    unit: "alterações feitas",
    every: "Quando uma tarefa precisa",
    schedule: { kind: "quando", when: "Quando uma tarefa precisar" },
    source: "registo",
    stop: {
      withAll: true,
      resume: "As tarefas voltam a poder alterar as lojas. O que falhou entretanto não se repete sozinho, a não ser a proteção de envio, que se tenta na noite seguinte.",
      stops:
        "Tudo o que o Claude altera nas lojas: produtos, coleções, importações, textos e tema. Também deixa de fechar a linha da proteção de envio, de corrigir moradas de clientes nas encomendas e de criar encomendas de troca, por isso uma encomenda pode seguir para a morada antiga.",
      keeps: "As lojas continuam a vender. O que alterar no Shopify, ou importar na Montagem, não é travado. Os reembolsos têm o seu botão.",
    },
  },
  {
    key: "encomendas_webhook",
    group: G.lojas,
    label: "Encomendas em tempo real",
    does: "Recebe do Shopify cada encomenda, alteração e reembolso, no momento.",
    unit: "avisos recebidos",
    every: "Sempre que há uma encomenda",
    schedule: { kind: "quando", when: "Na próxima encomenda" },
    source: "dados",
    stop: null,
    noStop: { text: "Não tem botão: só recebe dados e, parada, as vendas de hoje ficavam por contar.", href: "/lojas", link: "Ver as lojas" },
  },
  {
    key: "sync_vendas",
    group: G.lojas,
    label: "Sincronização das vendas",
    does: "Confere no Shopify as encomendas de cada loja ativa.",
    unit: "lojas sincronizadas",
    every: "Todos os dias à 1:00 (2:00 no verão)",
    schedule: { kind: "horas", times: ["01:00"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: false, resume: NEXT_TIME, stops: "A conferência das vendas durante a noite.", keeps: "As encomendas continuam a entrar em tempo real e o botão de sincronizar de cada loja funciona." },
  },
  {
    key: "sync_anuncios",
    group: G.lojas,
    label: "Gastos dos anúncios",
    does: "Vai buscar ao Google e à Meta o que se gastou em anúncios e relê as vendas por campanha dos últimos 30 dias, que o Google vai acertando.",
    unit: "lojas atualizadas",
    every: "Todos os dias à 1:00 (2:00 no verão)",
    schedule: { kind: "horas", times: ["01:00"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: false, resume: NEXT_TIME, stops: "A atualização dos gastos durante a noite. O lucro fica por acertar até se atualizar.", keeps: "Os anúncios continuam a correr e a gastar: isto só para a leitura dos números." },
  },
  {
    key: "agencia",
    group: G.lojas,
    label: "Agência",
    does: "Nas lojas ligadas na Agência, lê as campanhas do Google, decide o que subir, cortar ou pausar e lança as entregas aprovadas.",
    unit: "lojas vistas",
    every: "Todos os dias às 6:00 (7:00 no verão)",
    schedule: { kind: "horas", times: ["06:00"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: true, resume: NEXT_TIME, stops: "As decisões, as alterações nas campanhas e os lançamentos feitos pela Agência.", keeps: "As campanhas ficam no Google como estão, a correr e a gastar." },
  },
  {
    key: "radar",
    group: G.lojas,
    label: "Radar de Anúncios",
    does: "Procura na Biblioteca de Anúncios da Meta anúncios fortes dos concorrentes e das palavras da Pesquisa PR e põe-nos por aprovar.",
    unit: "sugestões novas",
    every: "Às segundas e quintas às 12:00 (13:00 no verão)",
    schedule: { kind: "horas", times: ["12:00"], tz: "UTC", weekday: [1, 4] },
    source: "registo",
    graceMin: 90,
    stop: { withAll: true, resume: NEXT_TIME, stops: "As pesquisas marcadas e o botão «Pesquisar agora».", keeps: "As sugestões que já existem continuam por aprovar." },
  },
  {
    key: "criativos",
    group: G.lojas,
    label: "Criativos e textos",
    does: "Recebe os pedidos de criativos aprovados e entrega as imagens na Montagem. Também traduz e limpa textos.",
    unit: "imagens",
    every: "Quando há um pedido",
    schedule: { kind: "quando", when: "Quando há um pedido" },
    source: "nenhuma",
    graceMin: 0,
    stop: { withAll: true, resume: "Os pedidos em fila seguem.", stops: "Pedidos novos e entregas de imagens e textos pelos assistentes.", keeps: "As imagens já entregues ficam na Montagem." },
  },
  {
    key: "agencia_envio",
    group: G.lojas,
    label: "Envio à agência",
    does: "Leva para o grupo da agência a ligação dos pacotes enviados na Montagem.",
    unit: "pacotes",
    every: "Na leitura do WhatsApp a seguir ao envio",
    schedule: { kind: "quando", when: "Quando alguém envia um pacote" },
    source: "nenhuma",
    graceMin: 0,
    stop: { withAll: true, resume: "O que ficou na fila volta a pedir o sim.", stops: "As mensagens para o grupo da agência.", keeps: "As ligações já enviadas continuam a abrir." },
  },
  {
    key: "resultados",
    group: G.lojas,
    label: "Resultados das coleções",
    does: "Aos 7 e aos 14 dias depois de a agência pôr a campanha no ar, guarda as vendas, o gasto e o lucro da coleção.",
    unit: "medições",
    every: "Todos os dias às 9:00 (10:00 no verão)",
    schedule: { kind: "horas", times: ["09:00"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: true, resume: NEXT_TIME, stops: "As medições aos 7 e aos 14 dias.", keeps: "Os resultados já guardados." },
  },
  {
    key: "resumo_colecoes",
    group: G.equipa,
    label: "Resumo diário das coleções",
    does: "Diz ao grupo da equipa o que no dia anterior se aprovou, publicou e enviou à agência. Sem movimento, não envia nada.",
    unit: "resumos enviados",
    every: "Todos os dias às 9:00 (10:00 no verão)",
    schedule: { kind: "horas", times: ["09:00"], tz: "UTC" },
    source: "registo",
    graceMin: 90,
    stop: { withAll: true, resume: DROPPED, stops: "O resumo diário das coleções no grupo da equipa.", keeps: "Os outros avisos do grupo têm o seu botão." },
  },
  {
    key: "conferencia",
    group: G.lojas,
    label: "Conferência",
    does: "Compara as sugestões e os criativos com o que é preciso e diz «Passa» ou «Rever».",
    unit: "conferências",
    every: "Quando há imagens ou sugestões por conferir",
    schedule: { kind: "quando", when: "Quando há imagens ou sugestões por conferir" },
    source: "nenhuma",
    graceMin: 0,
    stop: { withAll: true, resume: "A conferência continua com o que estiver por ver.", stops: "As conferências do assistente.", keeps: "Quem aprova continua a poder decidir sem elas." },
  },
  {
    key: "controlo_falhas",
    group: G.lojas,
    label: "Procura de falhas",
    does: "Compara o que ficou prometido ou por fazer com o que foi feito e passa a lista ao Chefe.",
    unit: "verificações",
    every: "De 15 em 15 minutos",
    schedule: { kind: "ponte" },
    source: "registo",
    graceMin: 45,
    stop: { withAll: false, resume: "Volta a verificar dentro de 15 minutos.", stops: "A lista de falhas do Chefe deixa de ser atualizada.", keeps: "Tudo o resto continua, mas sem este aviso." },
  },
  {
    key: "copia",
    group: G.lojas,
    label: "Cópia de segurança",
    does: "Guarda uma cópia da base de dados, uma vez por semana.",
    unit: "cópias feitas",
    every: "Aos domingos às 4:00 (5:00 no verão)",
    schedule: { kind: "horas", times: ["04:00"], tz: "UTC", weekday: 0 },
    source: "registo",
    graceMin: 90,
    stop: null,
    noStop: { text: "Liga-se e desliga-se nas Definições, no separador Cópias.", href: "/definicoes", link: "Abrir as Definições" },
  },
  claude("supply_chain", "Supply Chain", "Confere moradas, cotações, alfândega e entregas, e prepara os pedidos à Mia. As faturas novas são conferidas à segunda-feira.", lisbon("07:30"), "Todos os dias às 7:30", "A verificação diária de moradas, cotações, alfândega e entregas, e os pedidos à Mia que saem dela.", "registo"),
  // Quando não há nada para rever, esta tarefa não grava a hora: não se pode dizer que se atrasou.
  {
    ...claudeNoDeadline(
      "validacao",
      "Validação do Chefe",
      "Confere o trabalho das outras tarefas do atendimento.",
      lisbon(...VALIDATION),
      `Todos os dias às ${listed(VALIDATION)}`,
        "A conferência do trabalho das outras tarefas. Um erro delas pode passar sem ninguém o apanhar.",
      "registo",
    ),
    ...onlyWithWork(VALIDATION),
  },
  {
    ...claude("diaria_cs", "Diária do atendimento", "Revê os casos do dia e faz os reembolsos já confirmados.", { kind: "horas", times: ["07:47"], tz: "UTC" }, "Todos os dias às 7:47 (8:47 no verão)", "A revisão diária dos casos. Os reembolsos e créditos que já confirmou também ficam à espera, porque é esta tarefa que os faz."),
    launchSchedule: lisbon("07:47"),
    launchEvery: "Todos os dias às 7:47",
  },
  claude("relatorio", "Relatório do Chefe", "Escreve o relatório da manhã.", lisbon("08:17"), "Todos os dias às 8:17", "O relatório da manhã."),
  // No Claude são duas tarefas, uma por aviso: cada uma tem a sua chave.
  lauraNotice("cotacoes_laura", "Primeiro aviso das cotações à Laura", LAURA[0], "O primeiro aviso do dia à Laura."),
  lauraNotice("cotacoes_laura_2", "Segundo aviso das cotações à Laura", LAURA[1], "O segundo aviso do dia à Laura."),
  // A 23/12 é um lembrete que se marca a si próprio: para a app o lançar, tem primeiro de passar a tarefa.
  claude("resumo_18h", "Resumo das 18:00", "Procura falhas e prepara o resumo do dia para o grupo da equipa. Cada execução marca a do dia seguinte: se uma falhar, as outras deixam de acontecer.", lisbon("17:45"), "Todos os dias às 17:45", "O resumo do dia no grupo da equipa e a procura de falhas que o Chefe faz antes dele."),
];

export const routineOf = (key: string): Routine | undefined => ROUTINES.find((r) => r.key === key);

/** O «Parar» que vale para a rotina, conforme seja ou não a app a lançar a tarefa. */
export function stopOf(r: Routine, launched: boolean): Stop | null {
  // Por ligar, uma tarefa sem horário não corre: não há nada para parar.
  if (!launched) return r.onEvent ? null : r.stop;
  const certain = r.ifWork?.inClaude;
  const start = certain ? `Nas horas em que é a app a lançá-la, a tarefa não arranca nem gasta uso. Às ${certain.text}, pelo horário do Claude, ainda acorda, lê o aviso e termina.` : NO_START;
  if (r.launchStop) {
    // Estas tarefas só veem o «Parar tudo»: a hora que fica no Claude corre mesmo com o botão delas em pausa.
    const own = certain ? `Nas horas em que é a app a lançá-la, a tarefa não arranca nem gasta uso. Às ${certain.text}, pelo horário do Claude, continua a correr: só para lá, ou com «Parar tudo».` : NO_START;
    return { ...r.launchStop, keeps: `${r.launchStop.keeps} ${own}` };
  }
  return r.stop && { ...r.stop, withAll: true, keeps: r.stop.keeps.replace(WAKES, start) };
}

/* ---------- O que cada «Parar» trava ---------- */

const later = (a: Date | null, b: Date | null) => (!a ? b : !b ? a : a > b ? a : b);

/** Junta o «Parar tudo» com o botão da rotina. O próprio ganha no aviso, para se saber qual retomar. */
export function effectivePause(key: string, all: PauseState, own: PauseState): PauseState {
  const r = routineOf(key);
  // Uma rotina conhecida sem «withAll» (só lê, ou não tem botão, como a cópia) não para; uma chave desconhecida para.
  const global = r && !r.stop?.withAll ? null : all;
  const resumedAt = later(global?.resumedAt ?? null, own.resumedAt);
  if (own.paused) return { ...own, resumedAt, routine: r?.label ?? key };
  if (global?.paused) return { ...global, resumedAt };
  return { ...own, resumedAt };
}

/** A que rotina pertence uma mensagem da fila do WhatsApp. */
export function outboxRoutine(destino: "mia" | "equipa" | "primeflow" | "agencia", kind: string | null | undefined): string {
  if (destino === "agencia") return "agencia_envio";
  if (destino === "primeflow") return "primeflow_grupo";
  if (destino === "mia") return kind === "lista_diaria" ? "mia_lista" : "mia";
  if (kind === "resposta") return "equipa_respostas";
  if (kind === "ber") return "equipa_ber";
  if (kind === "resumo") return "resumo_colecoes";
  return ["lembrete", "colecao", "casos"].includes(kind ?? "") ? "equipa_lembretes" : "equipa_avisos";
}

/** Rotina que lê uma caixa de email, pelas lojas dela. As duas RivaSylt (IT e DE) partilham a mesma caixa. */
export function mailboxRoutine(stores: string[]): string | null {
  const key = `caixa_${(stores[0] ?? "").replace(/^rivasylt-(it|de)$/, "rivasylt")}`;
  return routineOf(key) ? key : null;
}

/** Rotina a que pertence uma ferramenta do conector que altera alguma coisa. null = nenhuma com botão próprio. */
export function toolRoutine(name: string, args: Record<string, unknown>): string | null {
  if (toolRunsWhilePaused(name, args)) return null;
  if (name === "case_reply_send") return "emails_envio";
  if (name === "case_compensation_run") return "compensacoes";
  if (name === "whatsapp_team_reply") return "equipa_respostas";
  if (name.startsWith("primeflow_")) return "primeflow_escrita";
  if (name === "shopify_graphql" || name.startsWith("collection_") || name.startsWith("theme_")) return "shopify_escrita";
  return null;
}

/** Resultado de uma alteração pelo conector. null = só pré-visualização, nada foi tentado. */
export function writeOutcome(args: Record<string, unknown>, result: { isError?: boolean; content: object[] }): "ok" | "erro" | null {
  if (args.confirm !== true) return null;
  const text = result.content.map((c) => ("text" in c ? String(c.text) : "")).join("\n");
  // Resposta da PrimeFlow sem nada para gravar: não foi feito nenhum pedido.
  if (!result.isError && /^(Nada a gravar\.|Nenhuma parte em erro de morada|A encomenda não está na PrimeFlow)/.test(text)) return null;
  // No «morada confirmada», cada linha a seguir à primeira é uma parte que falhou (menos o aviso entre parênteses retos).
  if (/^Morada confirmada na PrimeFlow: .*\n[^\s[]/.test(text)) return "erro";
  if (/: NÃO feito|A PrimeFlow (recusou|não confirmou)/.test(text)) return "erro";
  return result.isError || /"(\w*[uU]serErrors|errors)":\s*\[\s*[{"]|"error":\s*["{]/.test(text) ? "erro" : "ok";
}

/* ---------- Horários ---------- */

const MIN = 60_000;
const DAY = 86_400_000;
export const BRIDGE_EVERY_MS = 15 * MIN;

const parts = (d: Date, tz: Zone) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, Number(x.value)]),
  );
  return { y: p.year, m: p.month, d: p.day, asUtc: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) };
};

/** Todas as horas marcadas entre a semana passada e a próxima, por ordem. */
function occurrences(s: Extract<Schedule, { kind: "horas" }>, now: Date): Date[] {
  const today = parts(now, s.tz);
  const out: Date[] = [];
  for (let i = -8; i <= 8; i++) {
    const day = Date.UTC(today.y, today.m - 1, today.d) + i * DAY;
    if (s.weekday !== undefined && ![s.weekday].flat().includes(new Date(day).getUTCDay())) continue;
    for (const t of s.times) {
      const [h, m] = t.split(":").map(Number);
      const wall = day + (h * 60 + m) * MIN;
      const guess = wall - (parts(new Date(wall), s.tz).asUtc - wall);
      // Segunda volta para as noites em que a hora muda.
      out.push(new Date(guess + (wall - parts(new Date(guess), s.tz).asUtc)));
    }
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

/** Próxima vez. null = sem hora marcada. */
export function nextRun(s: Schedule, now: Date, lastBridge: Date | null): Date | null {
  if (s.kind === "horas") return occurrences(s, now).find((d) => d > now) ?? null;
  if (s.kind === "hora_a_hora") {
    const d = new Date(now);
    d.setUTCMinutes(s.minute, 0, 0);
    return d > now ? d : new Date(d.getTime() + 60 * MIN);
  }
  if (s.kind === "ponte") return lastBridge && new Date(lastBridge.getTime() + BRIDGE_EVERY_MS);
  return null;
}

/** Última hora marcada que já passou. null = sem hora marcada. */
export function previousRun(s: Schedule, now: Date): Date | null {
  if (s.kind === "horas") return occurrences(s, now).filter((d) => d <= now).at(-1) ?? null;
  if (s.kind === "hora_a_hora") return new Date(nextRun(s, now, null)!.getTime() - 60 * MIN);
  return null;
}

/** Já devia ter corrido e não correu? Sem última vez conhecida não se afirma nada. */
export function isLate(r: Routine, last: Date | null, now: Date): boolean {
  if (!last || !r.graceMin) return false;
  const grace = r.graceMin * MIN;
  if (r.schedule.kind === "ponte") return now.getTime() - last.getTime() > grace;
  const due = previousRun(r.schedule, now);
  if (!due) return false;
  // Dentro da folga da última hora marcada, conta a anterior.
  const expected = now.getTime() - due.getTime() > grace ? due : previousRun(r.schedule, new Date(due.getTime() - 1));
  // Cinco minutos de tolerância para relógios diferentes.
  return Boolean(expected && last.getTime() < expected.getTime() - 5 * MIN);
}

const clock = (d: Date) => d.toLocaleTimeString("pt-PT", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
const dayMonth = (d: Date) => d.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });

/** "daqui a 6 min", "hoje às 18:00", "amanhã às 07:30", "27/12 às 04:00". */
export function untilLabel(d: Date, now: Date): string {
  const min = Math.ceil((d.getTime() - now.getTime()) / MIN);
  if (min <= 0) return "a qualquer momento";
  if (min < 60) return `daqui a ${min} min`;
  if (dayKey(d) === dayKey(now)) return `hoje às ${clock(d)}`;
  return `${dayKey(d) === dayKey(new Date(now.getTime() + DAY)) ? "amanhã" : dayMonth(d)} às ${clock(d)}`;
}

/** "agora mesmo", "há 6 min", "hoje às 14:05", "ontem às 17:50", "20/12 às 09:00". */
export function sinceLabel(d: Date, now: Date): string {
  const min = Math.floor((now.getTime() - d.getTime()) / MIN);
  if (min < 1) return "agora mesmo";
  if (min < 60) return `há ${min} min`;
  if (dayKey(d) === dayKey(now)) return `hoje às ${clock(d)}`;
  return `${dayKey(d) === dayKey(new Date(now.getTime() - DAY)) ? "ontem" : dayMonth(d)} às ${clock(d)}`;
}

/* ---------- Provas das tarefas do Claude ---------- */

export type InboxRun = { startedAt?: Date | null; finishedAt?: Date | null; note?: string | null };

/** A tarefa acorda na mesma com «Parar tudo», lê o aviso e termina. */
export const wakesAndEnds = (r: Routine) => r.key.startsWith("caixa_") || r.group === G.claude;

/** Tarefa do Claude, na nuvem: a app não consegue ler lá se está ligada. */
export const inCloud = (r: Routine) => wakesAndEnds(r) || r.key === "emails_envio";

/** Execução de uma caixa pelo que a tarefa deixou gravado. null = ainda a meio. */
export function inboxRunOutcome(r: InboxRun, now: Date): { at: Date; ok: boolean; error: string } | null {
  if (!r.startedAt) return null;
  const at = r.startedAt;
  if (r.finishedAt && r.finishedAt >= at) {
    const stopped = /^\s*parou/i.test(r.note ?? "");
    return { at, ok: !stopped, error: stopped ? "A tarefa parou antes de acabar." : "" };
  }
  return now.getTime() - at.getTime() > 180 * MIN ? { at, ok: false, error: "Começou e não acabou." } : null;
}
