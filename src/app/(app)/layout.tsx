import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppSidebar } from "@/components/app-sidebar";
import { WorkspaceProvider } from "@/components/workspace-context";
import { PrivacyModeProvider } from "@/components/privacy-mode";
import { ScopeSync } from "@/components/scope-sync";
import { ScopeRouteGuard } from "@/components/scope-route-guard";
import { BottomNav } from "@/components/bottom-nav";
import { Topbar } from "@/components/topbar";
import { getCurrentUser, listUserWorkspaces } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { Store } from "@/models/Store";
import { TEAM_INVITES_ENABLED } from "@/lib/feature-flags";
import { listPendingInvitationsForUser } from "@/lib/invitations";
import { PendingInvitesBanner } from "@/components/pending-invites-banner";
import { AutomationPauseBanner } from "@/components/automation-pause-banner";
import { automationsBelongTo, loadPause } from "@/lib/automation-pause";
import { launchIssues } from "@/lib/automation-launch";
import { LaunchIssuesBanner } from "@/components/launch-issues-banner";
import { pauseTime } from "@/lib/automation-pause-core";
import { CsPendingBanner } from "@/components/cs-pending-banner";
import { AppViewModeShell } from "@/components/app-view-mode-shell";
import { AppViewModePathSync } from "@/components/app-view-mode-path-sync";
import { getAppViewModeForUser } from "@/lib/app-view-mode-prefs";
import { WorkspaceLiveSync } from "@/components/workspace-live-sync";
import { UnsavedTextGuard } from "@/components/unsaved-text";
import { PullToRefresh } from "@/components/pull-to-refresh";
import type { StoreOption } from "@/components/store-selector";
import { UploadTray } from "@/app/(app)/operacao/montagem/upload-queue";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  await connectToDatabase();
  const storeQuery = activeStoreQueryForUser(user);

  const storeDocs = await Store.find(storeQuery)
    .select("name operationStatus operationKilledAt")
    .sort({ name: 1 })
    .lean();
  const stores = storeDocs.map((s) => ({
    id: String(s._id),
    name: s.name,
    operationStatus: s.operationStatus as StoreOption["operationStatus"],
    operationKilledAt: s.operationKilledAt?.toISOString() ?? null,
  }));
  const storeIds = stores.map((s) => s.id);
  const workspaces = await listUserWorkspaces(user.id);

  const pendingInviteCount =
    TEAM_INVITES_ENABLED
      ? (
          await listPendingInvitationsForUser({
            id: user.id,
            email: user.email,
            username: user.username,
          })
        ).length
      : 0;

  const pause = await loadPause();
  const automations = await automationsBelongTo(user.workspaceId);
  const showPause = pause.paused && automations;
  // Um aviso que não se consegue ler não pode impedir a app de abrir.
  const notLaunched = automations ? await launchIssues().catch(() => []) : [];

  const initialAppViewMode = await getAppViewModeForUser(
    user.id,
    user.workspaceId,
  );

  return (
    <WorkspaceProvider
      key={user.workspaceId}
      workspaceId={user.workspaceId}
      workspaceName={user.workspaceName}
    >
      <AppViewModeShell
        workspaceId={user.workspaceId}
        initialMode={initialAppViewMode}
      >
      <AppViewModePathSync />
      <WorkspaceLiveSync />
      <PrivacyModeProvider>
      <Suspense fallback={null}>
        <ScopeSync workspaceId={user.workspaceId} storeIds={storeIds} />
        <ScopeRouteGuard />
      </Suspense>
      <div className="flex min-h-screen overflow-x-clip lg:h-dvh lg:overflow-hidden">
        <AppSidebar />
        <div className="flex min-w-0 flex-1 flex-col lg:overflow-y-auto">
          <Topbar user={user} stores={stores} workspaces={workspaces} />
          <PendingInvitesBanner count={pendingInviteCount} />
          {showPause && pause.pausedAt && (
            <AutomationPauseBanner since={pauseTime(pause.pausedAt)} byName={pause.pausedByName} />
          )}
          {notLaunched.length > 0 && <LaunchIssuesBanner labels={notLaunched.map((i) => i.label)} />}
          <CsPendingBanner />
          <main className="min-w-0 flex-1 p-4 pb-24 sm:p-5 lg:p-6 lg:pb-6">
            <PullToRefresh>{children}</PullToRefresh>
          </main>
        </div>
        <BottomNav />
        <UploadTray />
        <UnsavedTextGuard />
      </div>
      </PrivacyModeProvider>
      </AppViewModeShell>
    </WorkspaceProvider>
  );
}
