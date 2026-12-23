import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { offTopic, type Topic } from "../src/lib/mail/case-auto-topic.ts";

const why = (topic: Topic, text: string, language = "IT") => offTopic(text, topic, { language, orderNumber: "#9001", customerName: "Mario De Rossi" });

describe("offTopic", () => {
  it("deixa passar o pedido simples, com cortesia, nome, data e número da encomenda", () => {
    const ok: [Topic, string, string?][] = [
      ["cancel", "Buongiorno, per sbaglio ho ordinato 2 giacche uguali, se possibile eliminare una giacca, fatemi sapere. Grazie\n\nMario Rossi"],
      ["cancel", "[22/12 13:21]\nVorrei annullare l'ordine 9001 del 22/12/2026.\n\n23/12/2026 09:51 (formulário)\nÈ possibile annullare l'ordine?"],
      ["return", "Salve, vorrei fare il reso dell'ordine n. 9001. Come devo procedere?\nInviato da iPhone"],
      ["status", "Buongiorno, vorrei sapere dove si trova il mio ordine. Quando arriva?"],
      ["cancel", "Hai ricevuto un nuovo messaggio dal modulo di contatto del tuo\nnegozio online.\n\nNome:\nMario\n\nNumero Di Telefono:\n3330000000\n\nCommenta:\nVorrei annullare l'ordine. Grazie"],
      ["cancel", "Guten Tag, ich möchte meine Bestellung stornieren. Mit freundlichen Grüßen, Mario Rossi", "DE"],
      ["cancel", "Hallo, ik wil graag mijn bestelling annuleren. Alvast bedankt.", "NL"],
      ["status", "Hello, where is my order? When will it arrive?", "EN"],
      ["cancel", "Hi, can you cancel my order? I ordered by mistake.", "EN"],
    ];
    for (const [t, s, l] of ok) assert.equal(why(t, s, l), null, s);
  });
  it("retém outra pergunta, outro número, uma ligação ou uma palavra desconhecida", () => {
    const bad: [Topic, string, string?][] = [
      ["cancel", "Vorrei annullare l'ordine. E l'altro ordine 9002?"],
      ["cancel", "Vorrei annullare l'ordine. Potete?"],
      ["cancel", "Vorrei annullare, vedi https://example.com"],
      ["return", "Vorrei restituire l'articolo, è troppo stretto"],
      ["status", "Dov'è il mio ordine? È vera pelle?"],
      ["cancel", "Ich möchte stornieren. Haben Sie die Jacke auch in Grün?", "DE"],
      ["return", "Ik wil retourneren. Wie betaalt de verzendkosten?", "NL"],
      ["status", "Where is my order? Do you also have it in green?", "EN"],
      ["cancel", "Annuler ma commande", "FR"],
    ];
    for (const [t, s, l] of bad) assert.ok(why(t, s, l), s);
  });
  it("retém outro pedido escrito só com palavras comuns", () => {
    const bad: [Topic, string, string?][] = [
      ["cancel", "Buongiorno ho ordinato per errore gli stivali 38 ma volevo il 39 grazie"],
      ["cancel", "Vorrei annullare l'ordine e ordinare il cappotto"],
      ["cancel", "Non voglio annullare l'ordine"],
      ["cancel", "Ho cambiato idea, vorrei ricevere l'ordine"],
      ["cancel", "Ho annullato l'ordine, attendo il rimborso"],
      ["cancel", "Per errore ho ordinato solo una giacca, ne vorrei 2"],
      ["cancel", "Vorrei annullare l'ordine se non spedito oggi"],
      ["cancel", "Annullare ordine 9001 e anche l'ordine di ieri"],
      ["cancel", "Ho pagato due volte lo stesso ordine, vorrei il rimborso di un pagamento"],
      ["cancel", "Bitte die Bestellung nicht stornieren", "DE"],
      ["cancel", "Bitte stornieren. Von meinem Konto wurde doppelt abgebucht", "DE"],
      ["cancel", "Hi, I ordered 38 by mistake, I would like 40 please", "EN"],
      ["cancel", "Ik heb per ongeluk een jas besteld, ik wil een trui", "NL"],
      ["cancel", "Annullare l'ordine è stato un errore"],
      ["cancel", "Buongiorno, potete annullare la cancellazione dell'ordine? Grazie"],
      ["cancel", "Grazie ".repeat(600)],
      ["cancel", "Ho cambiato idea"],
      ["cancel", "Perché annullate l'ordine?"],
      ["cancel", "Buongiorno, annullate il mio ordine? Grazie"],
      ["cancel", "Storno dell'ordine?"],
      ["cancel", "Hi, cancel my order? Thanks", "EN"],
      ["cancel", "Ich möchte meine Bestellung widerrufen", "DE"],
      ["cancel", "Ho comprato due giacche. Annullare un cappotto"],
      ["return", "E il rimborso?"],
      ["return", "Devo restituire il prodotto?"],
      ["return", "Thank you for my refund", "EN"],
      ["status", "Ich habe mein Paket erhalten", "DE"],
      ["cancel", "Vorrei annullare l'ordine 👗?"],
      ["cancel", "Vorrei annullare l'ordine\n[anche la taglia m in verde]"],
      ["return", "Ho effettuato il reso, attendo il rimborso"],
      ["return", "Ho ordinato un cappotto e ho ricevuto una giacca, vorrei il reso"],
      ["return", "Vorrei rendere la giacca e avere il cappotto"],
      ["return", "I have returned the jacket and would like my refund", "EN"],
      ["status", "Il mio ordine arriva entro il 24 dicembre?"],
      ["status", "Ho ricevuto la giacca ma non il maglione, quando arriva?"],
      ["status", "Il tracking non da aggiornamenti da 10 giorni"],
      ["status", "Please deliver on 28 December as I am not in", "EN"],
    ];
    for (const [t, s, l] of bad) assert.ok(why(t, s, l), s);
  });
  it("no formulário, um campo que não se conhece retém", () => {
    const form = (extra: string) => `Hai ricevuto un nuovo messaggio dal modulo di contatto del tuo\nnegozio online.\n\n${extra}Nome:\nMario\n\nCommenta:\nVorrei annullare l'ordine.`;
    assert.equal(why("cancel", form("")), null);
    assert.equal(why("cancel", form("Numero Di Telefono:\n+39 333 0000000\n\n")), null);
    assert.match(why("cancel", form("Numero Di Telefono:\n333\nvorrei anche il verde\n\n"))!, /campos/);
    assert.match(why("cancel", form("").replace("Nome:\nMario", "Nome:\nMario ordine 9002"))!, /campos/);
    assert.match(why("cancel", form("Numero ordine: 9002\n\n"))!, /campo/);
    assert.match(why("cancel", form("Oggetto:\nAvete la taglia M?\n\n"))!, /campo/);
  });
  it("um nome estranho não rebenta nem esconde palavras", () => {
    const x = (customerName: string, text: string) => offTopic(text, "cancel", { language: "IT", orderNumber: "#9001", customerName });
    assert.equal(x("+39 333 (Mario)", "Vorrei annullare l'ordine.\nMario"), null);
    assert.ok(x("Rosa Verde", "Vorrei annullare l'ordine.\nRosa\nGrazie"));
  });
});
