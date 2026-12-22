import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import type { BackupManifest, RecoveryKey } from "@/lib/db-backup/format";
import { LOCK_MS, MANIFEST, PREFIX, groupBackups, isStale } from "@/lib/db-backup/policy";
import { blobStorage, readAll, storageReady } from "@/lib/db-backup/storage";
import { writeBackup } from "@/lib/db-backup/write";
import { AuthError, requireUser } from "@/lib/require-auth";
import { DbBackupState } from "@/models/DbBackup";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { Workspace } from "@/models/Workspace";

const KEY = { key: "default" };

export function appSecret(): string {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) throw new Error("Falta ENCRYPTION_KEY.");
  return secret;
}

export async function appDb() {
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) throw new Error("Sem ligação à base de dados.");
  return db;
}

/**
 * A cópia tem os dados de todos os espaços de trabalho. Por isso só lhe chega o proprietário da conta da JEL,
 * a que tem o WhatsApp e as rotinas ligados; qualquer pessoa registada é proprietária do seu próprio espaço.
 */
export async function ownsBackups(user: Pick<CurrentUser, "id" | "workspaceId">): Promise<boolean> {
  await connectToDatabase();
  const [bridge, workspace] = await Promise.all([
    WhatsAppBridge.findOne(KEY).select("workspaceId").lean(),
    Workspace.findById(user.workspaceId).select("ownerId").lean(),
  ]);
  return Boolean(bridge && workspace) && String(bridge!.workspaceId) === user.workspaceId && String(workspace!.ownerId) === user.id;
}

export async function requireBackupOwner(): Promise<CurrentUser> {
  const user = await requireUser();
  if (!(await ownsBackups(user))) throw new AuthError(403, "Só o proprietário pode usar as cópias.");
  return user;
}

export type BackupStatus = {
  storageReady: boolean;
  enabled: boolean;
  running: boolean;
  stale: boolean;
  lastSuccessAt: string | null;
  lastError: string;
  backups: { id: string; size: number }[];
};

const isRunning = (since: Date | null | undefined) => Boolean(since && Date.now() - since.getTime() < LOCK_MS);

export async function loadBackupStatus(): Promise<BackupStatus> {
  await connectToDatabase();
  const s = await DbBackupState.findOne(KEY).lean();
  const ready = storageReady();
  const failed = Boolean(s?.lastErrorAt && (!s.lastSuccessAt || s.lastErrorAt > s.lastSuccessAt));
  return {
    storageReady: ready,
    enabled: Boolean(s?.enabledAt),
    running: isRunning(s?.runningSince),
    stale: isStale({ enabledAt: s?.enabledAt ?? null, lastSuccessAt: s?.lastSuccessAt ?? null }),
    lastSuccessAt: s?.lastSuccessAt?.toISOString() ?? null,
    lastError: failed ? (s?.lastError ?? "") : "",
    backups: ready
      ? groupBackups(await blobStorage.list(PREFIX)).filter((g) => g.complete).map((g) => ({ id: g.id, size: g.size }))
      : [],
  };
}

/** Para o quadro "Para decidir": só lê a base, não o armazém. */
export async function backupIsStale(): Promise<{ stale: boolean; since: string | null }> {
  await connectToDatabase();
  const s = await DbBackupState.findOne(KEY).select("enabledAt lastSuccessAt").lean();
  const enabledAt = s?.enabledAt ?? null;
  const lastSuccessAt = s?.lastSuccessAt ?? null;
  return { stale: isStale({ enabledAt, lastSuccessAt }), since: (lastSuccessAt ?? enabledAt)?.toISOString() ?? null };
}

/** Guarda a chave que fecha as cópias e liga a cópia semanal. As cópias antigas continuam a abrir com o código antigo. */
export async function saveRecoveryKey(recovery: RecoveryKey): Promise<void> {
  await connectToDatabase();
  const now = new Date();
  await DbBackupState.updateOne(
    KEY,
    { $set: { publicKey: recovery.publicKey, privateKeyBox: recovery.privateKeyBox, keyCreatedAt: now, enabledAt: now } },
    { upsert: true },
  );
}

export async function readManifest(backupId: string): Promise<BackupManifest | null> {
  const file = await blobStorage.read(`${PREFIX}${backupId}/${MANIFEST}`);
  return file ? (JSON.parse((await readAll(file)).toString("utf8")) as BackupManifest) : null;
}

/** Reserva a vez de copiar. Devolve null se já houver uma cópia a correr ou se ainda não estiver ligada. */
export async function claimBackup() {
  await connectToDatabase();
  if (!storageReady()) return null;
  return DbBackupState.findOneAndUpdate(
    {
      ...KEY,
      enabledAt: { $ne: null },
      publicKey: { $ne: "" },
      $or: [{ runningSince: null }, { runningSince: { $lt: new Date(Date.now() - LOCK_MS) } }],
    },
    { $set: { runningSince: new Date() } },
    { returnDocument: "after" },
  ).lean();
}

/** Corre a cópia reservada por claimBackup e grava o resultado. */
export async function runClaimedBackup(state: NonNullable<Awaited<ReturnType<typeof claimBackup>>>): Promise<BackupManifest> {
  const mine = { ...KEY, runningSince: state.runningSince };
  try {
    const manifest = await writeBackup({
      db: await appDb(),
      storage: blobStorage,
      recovery: {
        publicKey: state.publicKey,
        privateKeyBox: { iv: state.privateKeyBox?.iv ?? "", data: state.privateKeyBox?.data ?? "" },
      },
      secret: appSecret(),
    });
    await DbBackupState.updateOne(mine, { $set: { runningSince: null, lastSuccessAt: new Date(), lastError: "" } });
    return manifest;
  } catch (e) {
    console.error("[copias]", e);
    const message = e instanceof Error ? e.message.slice(0, 300) : "Erro desconhecido.";
    await DbBackupState.updateOne(mine, { $set: { runningSince: null, lastErrorAt: new Date(), lastError: message } });
    throw e;
  }
}
