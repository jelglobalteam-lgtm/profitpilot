import "server-only";
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { ASSISTANT_SHORT, assignmentOf, canDo, isAssistant, keyWorks, tasksOf, type AgentScope, type Assignment, type Assistant } from "@/lib/agents/core";
import { connectToDatabase } from "@/lib/db";
import { AgentJob } from "@/models/AgentJob";
import { AgentKey } from "@/models/AgentKey";
import { AgentSettings } from "@/models/AgentSettings";

const PREFIX = "ppa_";
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export type AgentKeyView = { id: string; assistant: Assistant; ending: string; createdAt: string; lastUsedAt: string | null };
export type Agent = { keyId: mongoose.Types.ObjectId; workspaceId: mongoose.Types.ObjectId; assistant: Assistant; scopes: string[] };

export async function listAgentKeys(workspaceId: string): Promise<AgentKeyView[]> {
  await connectToDatabase();
  const rows = await AgentKey.find({ workspaceId, revokedAt: null }).sort({ createdAt: -1 }).lean();
  return rows.filter((k) => isAssistant(k.assistant)).map((k) => ({
    id: String(k._id), assistant: k.assistant as Assistant, ending: k.ending ?? "", createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
  }));
}

/** Quem faz cada tarefa. */
export async function loadAssignment(workspaceId: string): Promise<Assignment> {
  await connectToDatabase();
  return assignmentOf((await AgentSettings.findOne({ workspaceId }).lean())?.tasks as Record<string, unknown> | undefined);
}

export async function assignTask(workspaceId: string, task: AgentScope, to: Assistant | ""): Promise<void> {
  if (to && !canDo(to, task)) throw new Error("O Claude não cria imagens. Escolha outro assistente.");
  await connectToDatabase();
  if ((await loadAssignment(workspaceId))[task] === to) return;
  await AgentSettings.updateOne({ workspaceId }, { $set: { [`tasks.${task}`]: to } }, { upsert: true });
  // O que o anterior tinha a meio volta à fila, sem contar como tentativa. As imagens já entregues ficam.
  if (task === "criativos") await AgentJob.updateMany({ workspaceId, status: "a_trabalhar", manual: false }, { $set: { status: "em_fila", keyId: null, lockedUntil: null }, $inc: { attempts: -1 } });
}

/** Quem faz os criativos e se já está ligado. */
export async function creativeAssistant(workspaceId: string): Promise<{ name: string; connected: boolean }> {
  const a = (await loadAssignment(workspaceId)).criativos;
  return a ? { name: ASSISTANT_SHORT[a], connected: Boolean(await AgentKey.exists({ workspaceId, assistant: a, revokedAt: null })) } : { name: "", connected: false };
}

/** Devolve a chave completa. É a única vez que se pode ver. */
export async function createAgentKey(workspaceId: string, userId: string, assistant: Assistant): Promise<string> {
  await connectToDatabase();
  const key = PREFIX + randomBytes(32).toString("base64url");
  await AgentKey.create({ workspaceId, assistant, keyHash: hash(key), ending: key.slice(-4), createdBy: userId });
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
  if (!row || !keyWorks({ revokedAt: row.revokedAt ?? null, assistant: row.assistant })) return null;
  await AgentKey.updateOne({ _id: row._id }, { $set: { lastUsedAt: new Date() } });
  const assistant = row.assistant as Assistant;
  return { keyId: row._id, workspaceId: row.workspaceId, assistant, scopes: tasksOf(assistant, await loadAssignment(String(row.workspaceId))) };
}
