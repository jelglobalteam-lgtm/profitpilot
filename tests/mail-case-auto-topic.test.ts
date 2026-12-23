import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { offTopic, type Topic } from "../src/lib/mail/case-auto-topic.ts";

const why = (topic: Topic, text: string, language = "IT") => offTopic(text, topic, { language, orderNumber: "#9001", customerName: "Mario De Rossi" });

describe("offTopic", () => {
  it("deixa passar o pedido simples, com cortesia, nome, data e número da encomenda", () => {
    const ok: [Topic, string, string?][] = [
      ["cancel", "Buongiorno, per sbaglio ho fatto 2 stessi ordini di giacca, se possibile eliminare un ordine in più, fatemi sapere. Grazie\n\nMario Rossi"],
      ["cancel", "[22/12 13:21]\nVorrei annullare l'ordine 9001 del 22/12/2026.\n\n23/12/2026 09:51 (formulário)\nÈ possibile annullare l'ordine?"],
      ["return", "Salve, vorrei fare il reso dell'ordine n. 9001. Come devo procedere?\nInviato da iPhone"],
      ["status", "Buongiorno, vorrei sapere dove si trova il mio ordine. Quando arriva?"],
      ["cancel", "Hai ricevuto un nuovo messaggio dal modulo di contatto del tuo\nnegozio online.\n\nNome:\nMario\n\nNumero Di Telefono:\n3330000000\n\nCommenta:\nVorrei annullare l'ordine. Grazie"],
      ["cancel", "Guten Tag, ich möchte meine Bestellung stornieren. Mit freundlichen Grüßen, Mario Rossi", "DE"],
      ["cancel", "Hallo, ik wil graag mijn bestelling annuleren. Alvast bedankt.", "NL"],
      ["status", "Hello, where is my order? When will it arrive?", "EN"],
      ["cancel", "Hi, please cancel my order, I ordered twice by mistake.", "EN"],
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
  it("retém quem diz o contrário do pedido", () => {
    assert.match(why("cancel", "Non voglio annullare l'ordine")!, /contrário/);
    assert.match(why("cancel", "Bitte die Bestellung nicht stornieren", "DE")!, /contrário/);
    assert.ok(why("return", "I do not want to return it", "EN"));
  });
});
