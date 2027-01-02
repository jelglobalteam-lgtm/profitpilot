/**
 * Vários pacotes só com etiqueta são a mesma pergunta: na mensagem à Mia seguem num só ponto, com a lista, em vez de o texto
 * se repetir por encomenda (Emanuel, 02/01/2027). Cada pedido continua gravado à parte, para se poder deixar de fora, repor
 * ou responder sozinho: só a apresentação os junta.
 */
type Lang = "en" | "pt";

/** O texto que label-wait.ts escreve (labelAsks). Um pedido com qualquer outra palavra segue no seu próprio ponto. */
const ASK: Record<Lang, RegExp> = {
  en: /^Order (#\d+(?:-[A-Z]+)?(?: and \d+-[A-Z]+)*) \(([^)]+)\), tracking ([A-Z0-9]+)\. Only label information since (\d{2}\/\d{2})\. Has the parcel left the warehouse\? If not, when will it ship\?$/,
  pt: /^Encomenda (#\d+(?:-[A-Z]+)?(?: e \d+-[A-Z]+)*) \(([^)]+)\), rastreio ([A-Z0-9]+)\. Só informação da etiqueta desde (\d{2}\/\d{2})\. O pacote já saiu do armazém\? Se não, quando sai\?$/,
};

const SAY = {
  en: {
    intro: "These parcels only have label information. Have they left the warehouse? If not, when will each one ship?",
    line: (m: RegExpExecArray) => `*${m[1]}* (${m[2]}), tracking ${m[3]}, label since ${m[4]}`,
  },
  pt: {
    intro: "Estes pacotes só têm informação da etiqueta. Já saíram do armazém? Se não, quando sai cada um?",
    line: (m: RegExpExecArray) => `*${m[1]}* (${m[2]}), rastreio ${m[3]}, etiqueta desde ${m[4]}`,
  },
};

type Ask = { en: string; pt: string };

/** É a pergunta da etiqueta, igual nas duas línguas? Se só uma o for, a lista não teria os mesmos pacotes em ambas. */
export function isLabelAsk(i: Ask): boolean {
  const [en, pt] = [ASK.en.exec(i.en.trim()), ASK.pt.exec(i.pt.trim())];
  return Boolean(en && pt && en[1].replaceAll(" and ", " e ") === pt[1] && en.slice(2).join() === pt.slice(2).join());
}

/** O texto em inglês é, palavra por palavra, o da pergunta da etiqueta sobre uma só encomenda? */
export const isLabelText = (en: string): boolean => ASK.en.test(en.trim());

/** A pergunta única. A loja vai em cada linha: é por ela que a app liga a encomenda à loja certa (citedOrders). */
export function labelListText(asks: Ask[], lang: Lang): string {
  const rows = asks.map((a) => ASK[lang].exec(a[lang].trim())).filter((m) => m !== null);
  return [SAY[lang].intro, ...rows.map(SAY[lang].line)].join("\n");
}
