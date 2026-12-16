import "server-only";
import mongoose, { Types } from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { AdPlatformCredential } from "@/models/AdPlatformCredential";
import { AdAccount } from "@/models/AdAccount";
import {
  encryptAdCredentials,
  decryptAdCredentials,
  type GoogleCredentials,
} from "@/lib/ad-accounts";
import type { AdPlatform } from "@/lib/ad-spend-platforms";

export type WorkspaceGoogleLogin = {
  id: string;
  loginEmail: string;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function listWorkspaceGoogleLogins(
  workspaceId: string,
): Promise<WorkspaceGoogleLogin[]> {
  await connectToDatabase();
  const rows = await AdPlatformCredential.find({
    workspaceId: new mongoose.Types.ObjectId(workspaceId),
    platform: "google",
    deletedAt: null,
  })
    .sort({ loginEmail: 1 })
    .lean();

  return rows.map((r) => ({
    id: String(r._id),
    loginEmail: r.loginEmail,
  }));
}

async function upsertWorkspacePlatformCredential(
  workspaceId: Types.ObjectId | string,
  platform: AdPlatform | "google-sheets",
  loginEmail: string,
  refreshToken: string,
): Promise<WorkspaceGoogleLogin> {
  await connectToDatabase();
  const email = normalizeEmail(loginEmail || "google@sem-email");
  const credentials = encryptAdCredentials({ refreshToken: refreshToken.trim() });

  const row = await AdPlatformCredential.findOneAndUpdate(
    {
      workspaceId: new mongoose.Types.ObjectId(workspaceId),
      platform,
      loginEmail: email,
      deletedAt: null,
    },
    {
      $set: {
        workspaceId: new mongoose.Types.ObjectId(workspaceId),
        platform,
        loginEmail: email,
        credentials,
      },
    },
    { upsert: true, new: true },
  ).lean();

  if (!row) {
    throw new Error("Não foi possível guardar o login Google.");
  }

  if (platform === "google") {
    await propagateGoogleTokenToAdAccounts(workspaceId, email, refreshToken);
  }

  return { id: String(row._id), loginEmail: row.loginEmail };
}

/**
 * Cada conta Google Ads guarda uma cópia do refresh token de quando foi ligada.
 * Ao reautorizar o Gmail, actualiza essas cópias (mantém o loginCustomerId/MCC)
 * para o sync não continuar a usar um token expirado.
 */
async function propagateGoogleTokenToAdAccounts(
  workspaceId: Types.ObjectId | string,
  loginEmail: string,
  refreshToken: string,
  allowUnlinked = false,
): Promise<number> {
  const token = refreshToken.trim();
  if (!token) return 0;
  const email = normalizeEmail(loginEmail);
  const accounts = await AdAccount.find({
    workspaceId: new mongoose.Types.ObjectId(workspaceId),
    platform: "google",
    deletedAt: null,
  })
    .select("_id credentials linkedLoginEmail")
    .lean();

  let updated = 0;
  for (const acc of accounts) {
    const linked = normalizeEmail(acc.linkedLoginEmail ?? "");
    if (linked ? linked !== email : !allowUnlinked) continue;
    let current: GoogleCredentials;
    try {
      current = decryptAdCredentials<GoogleCredentials>(acc.credentials);
    } catch {
      current = { refreshToken: "" };
    }
    if (current.refreshToken?.trim() === token) continue;
    const next: Record<string, string> = { refreshToken: token };
    if (current.loginCustomerId?.trim()) {
      next.loginCustomerId = current.loginCustomerId.trim();
    }
    await AdAccount.updateOne(
      { _id: acc._id },
      {
        $set: {
          credentials: encryptAdCredentials(next),
          status: "active",
          lastSyncError: null,
          ...(linked ? {} : { linkedLoginEmail: email }),
        },
      },
    );
    updated += 1;
  }
  return updated;
}

/** Garante que as contas Google Ads usam o token mais recente do Gmail do workspace. */
export async function refreshGoogleAdAccountTokens(
  workspaceId: Types.ObjectId | string,
): Promise<number> {
  await connectToDatabase();
  const creds = await AdPlatformCredential.find({
    workspaceId: new mongoose.Types.ObjectId(workspaceId),
    platform: "google",
    deletedAt: null,
  })
    .select("loginEmail credentials")
    .lean();
  let total = 0;
  for (const c of creds) {
    let token = "";
    try {
      token = decryptAdCredentials<GoogleCredentials>(c.credentials).refreshToken ?? "";
    } catch {
      continue;
    }
    total += await propagateGoogleTokenToAdAccounts(
      workspaceId,
      c.loginEmail,
      token,
      creds.length === 1,
    );
  }
  return total;
}

export async function upsertWorkspaceGoogleCredential(
  workspaceId: Types.ObjectId | string,
  loginEmail: string,
  refreshToken: string,
): Promise<WorkspaceGoogleLogin> {
  return upsertWorkspacePlatformCredential(
    workspaceId,
    "google",
    loginEmail,
    refreshToken,
  );
}

export async function upsertWorkspaceGoogleSheetsCredential(
  workspaceId: Types.ObjectId | string,
  loginEmail: string,
  refreshToken: string,
): Promise<WorkspaceGoogleLogin> {
  return upsertWorkspacePlatformCredential(
    workspaceId,
    "google-sheets",
    loginEmail,
    refreshToken,
  );
}

export async function getWorkspacePlatformRefreshToken(
  workspaceId: string,
  platform: AdPlatform | "google-sheets",
  credentialId?: string,
): Promise<{ refreshToken: string; loginEmail: string } | null> {
  await connectToDatabase();
  const filter: Record<string, unknown> = {
    workspaceId: new mongoose.Types.ObjectId(workspaceId),
    platform,
    deletedAt: null,
  };
  if (credentialId) {
    if (!mongoose.isValidObjectId(credentialId)) return null;
    filter._id = new mongoose.Types.ObjectId(credentialId);
  }

  const row = credentialId
    ? await AdPlatformCredential.findOne(filter).lean()
    : await AdPlatformCredential.findOne(filter).sort({ updatedAt: -1 }).lean();

  if (!row) return null;
  const creds = decryptAdCredentials<GoogleCredentials>(row.credentials);
  if (!creds.refreshToken?.trim()) return null;
  return {
    refreshToken: creds.refreshToken.trim(),
    loginEmail: row.loginEmail,
  };
}

export async function hasWorkspaceGoogleSheetsCredential(
  workspaceId: string,
): Promise<boolean> {
  const cred = await getWorkspacePlatformRefreshToken(
    workspaceId,
    "google-sheets",
  );
  return cred != null;
}

export async function getWorkspaceGoogleRefreshToken(
  workspaceId: string,
  credentialId: string,
): Promise<{ refreshToken: string; loginEmail: string } | null> {
  return getWorkspacePlatformRefreshToken(workspaceId, "google", credentialId);
}

export async function saveWorkspaceGoogleCredentialManual(
  workspaceId: string,
  loginEmail: string,
  refreshToken: string,
): Promise<WorkspaceGoogleLogin> {
  const trimmed = refreshToken.trim();
  if (trimmed.length < 10) {
    throw new Error("Refresh token inválido.");
  }
  const email = loginEmail.trim();
  if (!email.includes("@")) {
    throw new Error("Indica o email do Gmail usado no Google Ads.");
  }
  return upsertWorkspaceGoogleCredential(workspaceId, email, trimmed);
}

export async function softDeleteWorkspaceCredential(
  workspaceId: string,
  credentialId: string,
  platform: AdPlatform,
): Promise<boolean> {
  if (!mongoose.isValidObjectId(credentialId)) return false;
  await connectToDatabase();
  const res = await AdPlatformCredential.updateOne(
    {
      _id: new mongoose.Types.ObjectId(credentialId),
      workspaceId: new mongoose.Types.ObjectId(workspaceId),
      platform,
      deletedAt: null,
    },
    { $set: { deletedAt: new Date() } },
  );
  return res.modifiedCount > 0;
}
