import "server-only";
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { isScope, keyWorks, type AgentScope } from "@/lib/agents/core";
import { connectToDatabase } from "@/lib/db";
import { AgentKey } from "@/models/AgentKey";

const PREFIX = "ppa_";
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export type AgentKeyView = { id: string; name: string; scopes: AgentScope[]; ending: string; createdAt: string; lastUsedAt: string | null };
export type Agent = { keyId: mongoose.Types.ObjectId; workspaceId: mongoose.Types.ObjectId; name: string; scopes: string[] };

export async function listAgentKeys(workspaceId: string): Promise<AgentKeyView[]> {
  await connectToDatabase();
  const rows = await AgentKey.find({ workspaceId, revokedAt: null }).sort({ createdAt: -1 }).lean();
  return rows.map((k) => ({
    id: String(k._id), name: k.name, scopes: k.scopes.filter(isScope), ending: k.ending ?? "", createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
  }));
}

/** Devolve a chave completa. É a única vez que se pode ver. */
export async function createAgentKey(workspaceId: string, userId: string, name: string, scopes: AgentScope[]): Promise<string> {
  await connectToDatabase();
  const key = PREFIX + randomBytes(32).toString("base64url");
  await AgentKey.create({ workspaceId, name, scopes, keyHash: hash(key), ending: key.slice(-4), createdBy: userId });
  return key;
}

export async function revokeAgentKey(workspaceId: string, id: string): Promise<void> {
  if (!mongoose.isValidObjectId(id)) throw new Error("Chave não encontrada.");
  await connectToDatabase();
  await AgentKey.updateOne({ _id: id, workspaceId, revokedAt: null }, { $set: { revokedAt: new Date() } });
}

export async function agentFrom(authorization: string | null): Promise<Agent | null> {
  const key = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
  if (!key.startsWith(PREFIX) || key.length > 100) return null;
  await connectToDatabase();
  const row = await AgentKey.findOne({ keyHash: hash(key) }).lean();
  if (!row || !keyWorks({ revokedAt: row.revokedAt ?? null, scopes: row.scopes })) return null;
  await AgentKey.updateOne({ _id: row._id }, { $set: { lastUsedAt: new Date() } });
  return { keyId: row._id, workspaceId: row.workspaceId, name: row.name, scopes: row.scopes };
}
