import mongoose, { Schema } from "mongoose";
import { INVOICE_KINDS } from "@/lib/cs-invoices";

const LineSchema = new Schema(
  {
    label: { type: String, default: "" },
    spend: { type: Number, default: 0 },
    fee: { type: Number, default: 0 },
    /** Conta Google Ads (só dígitos) e período da linha, quando a fatura da agência os traz. */
    account: { type: String, default: "" },
    from: { type: String, default: null },
    to: { type: String, default: null },
  },
  { _id: false },
);

/** Faturas da Mia (imposto UE e recargas de saldo) e da agência Google. */
const CsInvoiceSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    kind: { type: String, enum: INVOICE_KINDS, required: true },
    number: { type: String, required: true },
    issueDate: { type: Date, required: true },
    dueDate: { type: Date, default: null },
    currency: { type: String, default: "EUR" },
    amount: { type: Number, required: true },
    /** Loja a que a fatura pertence ("Store Name" do PDF da Mia). */
    storeName: { type: String, default: "" },
    paid: { type: Boolean, default: false },
    quantity: { type: Number, default: null },
    orderFrom: { type: Number, default: null },
    orderTo: { type: Number, default: null },
    /** Saldo ("All left") indicado pela Mia após esta fatura. */
    miaBalance: { type: Number, default: null },
    periodFrom: { type: Date, default: null },
    periodTo: { type: Date, default: null },
    lines: { type: [LineSchema], default: [] },
    /** Intervalo tal como vem no PDF da Mia (com as letras das partes). */
    rangeText: { type: String, default: "" },
    /** Linhas do resumo do PDF da Mia (normalmente "EU Customs Duty"). */
    label: { type: String, default: "" },
    /** Créditos descontados na própria fatura (ex.: diferenças de preço de trocas). */
    credits: { type: [Number], default: [] },
    /** "whatsapp" quando a app leu o PDF sozinha; vazio quando foi registada à mão. */
    source: { type: String, default: "" },
    notes: { type: String, default: "" },
    /** Avisos desta fatura que o Emanuel já viu e dispensou (texto do aviso). */
    dismissed: { type: [String], default: [] },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "cs_invoices" },
);

CsInvoiceSchema.index({ workspaceId: 1, kind: 1, number: 1 });

export type CsInvoiceDoc = mongoose.InferSchemaType<typeof CsInvoiceSchema> & { _id: mongoose.Types.ObjectId };

export const CsInvoice =
  (mongoose.models.CsInvoice as mongoose.Model<CsInvoiceDoc>) ||
  mongoose.model<CsInvoiceDoc>("CsInvoice", CsInvoiceSchema);
