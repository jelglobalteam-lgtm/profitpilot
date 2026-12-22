import mongoose, { Schema } from "mongoose";

/** Estado das cópias da base de dados: um só registo para toda a app. Sem `enabledAt`, a cópia semanal não corre. */
const DbBackupStateSchema = new Schema(
  {
    key: { type: String, required: true, default: "default" },
    enabledAt: { type: Date, default: null },
    /** Chave que fecha as cópias. A que as abre só existe fechada com o código de recuperação. */
    publicKey: { type: String, default: "" },
    privateKeyBox: { iv: { type: String, default: "" }, data: { type: String, default: "" } },
    keyCreatedAt: { type: Date, default: null },
    runningSince: { type: Date, default: null },
    lastSuccessAt: { type: Date, default: null },
    lastErrorAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
  },
  { timestamps: true, collection: "db_backup_state" },
);
DbBackupStateSchema.index({ key: 1 }, { unique: true });

/** Registo de cada reposição, com o que lá estava antes, para se poder voltar atrás. */
const DbBackupRestoreSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    backupId: { type: String, required: true },
    collectionName: { type: String, required: true },
    recordIds: { type: [String], default: [] },
    /** BSON do registo substituído; null quando o registo já não existia. */
    previous: { type: Buffer, default: null },
  },
  { timestamps: true, collection: "db_backup_restores" },
);

export type DbBackupStateDoc = mongoose.InferSchemaType<typeof DbBackupStateSchema> & { _id: mongoose.Types.ObjectId };
export type DbBackupRestoreDoc = mongoose.InferSchemaType<typeof DbBackupRestoreSchema> & { _id: mongoose.Types.ObjectId };

export const DbBackupState =
  (mongoose.models.DbBackupState as mongoose.Model<DbBackupStateDoc>) ||
  mongoose.model<DbBackupStateDoc>("DbBackupState", DbBackupStateSchema);

export const DbBackupRestore =
  (mongoose.models.DbBackupRestore as mongoose.Model<DbBackupRestoreDoc>) ||
  mongoose.model<DbBackupRestoreDoc>("DbBackupRestore", DbBackupRestoreSchema);
