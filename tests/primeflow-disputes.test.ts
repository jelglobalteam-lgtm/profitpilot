import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { disputeCostBlocker } from "../src/lib/cost-guard-core.ts";
import { disputeFindings } from "../src/lib/failure-checks-core.ts";
import { toPart, type PfCall } from "../src/lib/primeflow/core.ts";
import { cropPhoto, joinPhotos, parseCrop } from "../src/lib/primeflow/dispute-photo.ts";
import { disputesReport, fetchThreads, mergeDisputes, openDisputeBlocker, openSpecials, pastDisputes, planDispute, REPLACES_SPECIAL, siblingDisputes, waitingDisputes, waitingSince } from "../src/lib/primeflow/disputes.ts";

const wait = async () => {};
const part = (id: string, number: string, over: Record<string, unknown> = {}) =>
  toPart({ id, order_group_id: "40", status: "Fulfilled", order_payment_status: "1", line_item: { app_order_detail_number: number, product_title: "Casaco" }, store: { name: "loja-a" }, ...over });
const parts = [part("11", "1003-A-1"), part("12", "1003-A-2"), part("13", "1003-B-1", { order_group_id: "41" })];
const input = { parts: ["1003-A-1"], issue: "danificado", solution: "reenviar", message: "The jacket arrived with stains.", otherReason: "", photos: 1 };

const msg = (sender_role: string, created_at: string, message = "") => ({ sender_role, created_at, message });
/** Forma da documentação: a conversa vem da mais recente para a mais antiga. */
const row = (over: Record<string, unknown> = {}, dispute: Record<string, unknown> = {}) => ({
  order_id: "40",
  app_order_detail_number: "1003-A",
  store_name: "loja-a",
  disputes: [
    {
      dispute_id: "7", dispute_created_at: "2026-09-13 10:00:00", dispute_issue: "The customer got damaged product", requested_dispute_solution: "Resend",
      dispute_status: "open", resolution_status: "pending", client_accepted: null,
      dispute_conversation: [msg("agent", "2026-11-17 08:00:00", "Looking forward to your reply"), msg("client", "2026-09-13 10:00:00", "Please check")],
      ...dispute,
    },
  ],
  ...over,
});

describe("abrir uma disputa", () => {
  it("leva só a linha pedida; a letra sozinha apanha todas as dela", () => {
    assert.deepEqual(planDispute(parts, input).body, { mapping_ids: "11", dispute_issue: 2, dispute_solution: 2, dispute_conversion: "The jacket arrived with stains." });
    assert.equal(planDispute(parts, { ...input, parts: ["#1003-a"] }).body?.mapping_ids, "11,12");
  });
  it("«outro» leva o motivo escrito e não precisa de fotografia", () => {
    const body = planDispute(parts, { ...input, issue: "outro", otherReason: "Returned to sender", photos: 0 }).body;
    assert.deepEqual([body?.dispute_issue, body?.others_reason], [4, "Returned to sender"]);
  });
  it("recusa o que não se pode ou não se deve disputar", () => {
    const err = (over: Partial<typeof input>, ps = parts) => planDispute(ps, { ...input, ...over }).error;
    assert.match(err({ parts: [] }), /Indique as partes/);
    assert.match(err({ parts: ["1003-A-1", "1003-C"] }), /Não há a parte 1003-C/);
    assert.match(err({ parts: ["1003"] }), /Não há a parte/);
    assert.match(err({ photos: 0 }), /precisa de fotografias/);
    assert.match(err({ issue: "toString" }), /Motivo inválido/);
    assert.match(err({ solution: "desconto" }), /Solução inválida/);
    assert.match(err({ issue: "outro" }), /other_reason/);
    assert.match(err({ message: "hi" }), /mensagem/);
    assert.match(err({}, [part("11", "1003-A-1", { order_payment_status: "0" })]), /não está paga/);
    assert.match(err({}, [part("11", "1003-A-1", { status: "Refund" })]), /já está cancelada ou reembolsada/);
    assert.match(err({}, []), /não está na PrimeFlow/);
  });
  it("não abre com disputa aberta para a mesma parte", () => {
    const [a, , b] = parts;
    assert.match(openDisputeBlocker([a], [row()]), /Já há uma disputa aberta para 1003-A/);
    assert.match(openDisputeBlocker([a], [row({ order_id: "" })]), /1003-A/);
    assert.equal(openDisputeBlocker([b], [row()]), "");
    assert.equal(openDisputeBlocker([a], [row({ order_id: "99", store_name: "loja-b" })]), "", "o mesmo número noutra loja é outra encomenda");
    assert.notEqual(openDisputeBlocker([a], mergeDisputes([[row({ disputes: null })]])), "");
  });
  it("duas letras com o mesmo id de encomenda são partes diferentes (1147-A e 1147-B)", () => {
    const a = part("21", "1147-A-1", { order_group_id: "50" });
    const b = part("22", "1147-B-2", { order_group_id: "50" });
    const open = [row({ order_id: "50", app_order_detail_number: "1147-A" })];
    assert.match(openDisputeBlocker([a], open), /1147-A/);
    assert.match(openDisputeBlocker([a, b], open), /1147-A/);
    assert.equal(openDisputeBlocker([b], open), "");
    assert.match(siblingDisputes([b], open), /disputa aberta para 1147-A: confirme/);
    assert.equal(siblingDisputes([a], open), "");
    assert.deepEqual(openSpecials([b], open, input.message), { error: "", note: "" });
    assert.match(openDisputeBlocker([b], [row({ order_id: "50", app_order_detail_number: "" })]), /encomenda 50/, "sem número na lista, na dúvida trava");
  });
  it("com solicitação especial aberta, só se a mensagem disser que a substitui", () => {
    const [a, , b] = parts;
    assert.match(openSpecials([a], [row()], input.message).error, /tem de dizer que a disputa a substitui/);
    assert.match(openSpecials([a], [row()], "See our special request, please send a replacement.").error, /substitui/);
    const ok = openSpecials([a], [row()], `${input.message} ${REPLACES_SPECIAL}`);
    assert.equal(ok.error, "");
    assert.match(ok.note, /solicitação especial aberta para 1003-A/);
    assert.deepEqual(openSpecials([b], [row()], input.message), { error: "", note: "" });
  });
  it("mostra a que já foi recusada", () => {
    assert.equal(pastDisputes([parts[0]], [row({}, { resolution_status: "declined" })]), "1003-A: Resend, declined (2026-09-13)");
  });
  it("só com as palavras dele, sobre esta encomenda, e sem aceitar custos", () => {
    const now = new Date("2026-12-23T20:00:00Z");
    const r = { message: input.message, order: "#1003", quote: "Abre a disputa da #1003", saidAt: "2026-12-23T19:00:00Z", messageId: "cmsg_abcdefgh1" };
    assert.equal(disputeCostBlocker(r, now), null);
    assert.equal(disputeCostBlocker({ ...r, quote: "Sim, podes abrir" }, now), null);
    assert.match(disputeCostBlocker({ ...r, quote: "" }, now) ?? "", /pedido escrito/);
    assert.match(disputeCostBlocker({ ...r, quote: "Abre a da #1004" }, now) ?? "", /não falam de #1003/);
    assert.match(disputeCostBlocker({ ...r, message: "Please resend, we accept the fee of €8." }, now) ?? "", /nunca se aceitam/);
  });
});

describe("ler as disputas", () => {
  it("pede desde sempre e segue as páginas; a meio dá erro", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const call = (pageCount: number): PfCall => async (_path, body) => {
      seen.push(body);
      return { status: 200, body: { success: true, data: { disputes: [row({}, { dispute_id: String(body.page) })], pageCount } } };
    };
    assert.equal((await fetchThreads(call(2), "disputes", "open", wait)).length, 2);
    assert.deepEqual(seen, [1, 2].map((page) => ({ dispute_type: "open", page, min_date: "2020-01-01" })));
    await assert.rejects(fetchThreads(call(99), "disputes", "open", wait), /mais páginas/);
    assert.deepEqual(await fetchThreads(async () => ({ status: 404, body: { success: false } }), "special_requests", "open", wait), []);
  });
  it("a mesma disputa em dois estados conta uma vez", () => {
    assert.equal(mergeDisputes([[row()], [row()]]).length, 1);
  });
  it("espera por nós quando o fornecedor escreveu por último, ou recusou sem resposta", () => {
    const x = (over: Record<string, unknown>) => waitingSince(row({}, over).disputes[0]);
    assert.equal(x({}), "2026-11-17 08:00:00");
    assert.equal(x({ dispute_conversation: [msg("client", "2026-11-18 08:00:00"), msg("agent", "2026-11-17 08:00:00")] }), "");
    assert.equal(x({ dispute_conversation: [] }), "");
    assert.equal(x({ resolution_status: "approved" }), "");
    assert.equal(x({ resolution_status: "declined", client_accepted: false, resolution_updated_at: "2026-11-20 08:00:00" }), "2026-11-20 08:00:00");
    assert.equal(x({ resolution_status: "declined", client_accepted: true }), "");
    assert.equal(x({ resolution_status: "declined", client_accepted: null }), "");
  });
  it("o relatório mostra a última mensagem, não a primeira", () => {
    const text = disputesReport([row()]);
    assert.match(text, /^1 disputa\(s\), 1 à espera de resposta nossa/);
    assert.match(text, /ESPERA RESPOSTA NOSSA desde 2026-11-17 · 1003-A \(loja-a\).*Looking forward to your reply/);
    assert.equal(disputesReport([]), "Nenhuma disputa nesse estado.");
  });
  it("uma mensagem nova volta a avisar no controlo de falhas", () => {
    const [w] = waitingDisputes([row()]);
    const [f] = disputeFindings(w);
    assert.deepEqual([f.check, f.ref, f.since?.toISOString()], ["disputa_por_responder", "#1003-A", "2026-11-17T08:00:00.000Z"]);
    assert.notEqual(disputeFindings({ ...w, since: "2026-11-18 08:00:00" })[0].key, f.key);
  });
});

describe("várias fotografias numa só imagem", () => {
  const photo = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();
  it("junta todas, sem cortar", async () => {
    const out = await joinPhotos([await photo(300, 100, "#ff0000"), await photo(100, 300, "#00ff00"), await photo(200, 200, "#0000ff")]);
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [2016, 2016]);
    const strongest = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]].map((v) => v > 128);
    };
    assert.deepEqual([strongest(20, 500), strongest(1516, 20), strongest(500, 1516), strongest(1516, 1516)], [
      [true, false, false], [false, true, false], [false, false, true], [true, true, true],
    ]);
  });
  it("corta pela zona pedida e recusa zonas sem sentido", async () => {
    const meta = await sharp(await cropPhoto(await photo(200, 100, "#ff0000"), [10, 0, 60, 50])).metadata();
    assert.deepEqual([meta.width, meta.height], [100, 50]);
    assert.deepEqual(parseCrop([0, 10, 100, 80]), [0, 10, 100, 80]);
    for (const bad of [[0, 0, 100], [60, 0, 10, 100], [0, 0, 120, 100], ["a", 0, 100, 100], "0,0,1,1"]) assert.equal(parseCrop(bad), null);
  });
  it("uma vai tal como está; mais de 6 não", async () => {
    const one = await photo(50, 50, "#ffffff");
    assert.equal(await joinPhotos([one]), one);
    await assert.rejects(joinPhotos(Array(7).fill(one)), /entre 1 e 6/);
  });
});
