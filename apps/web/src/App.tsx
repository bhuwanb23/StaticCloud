import { Compass } from "lucide-react";
import { BrowserRouter, Link, Navigate, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./app/error-boundary.js";
import { PublicOnly, RequireAuth, RequirePlatform } from "./app/guards.js";
import { AppProviders } from "./app/providers.js";
import { AccountPage } from "./features/account/AccountPage.js";
import { AuditPage } from "./features/admin/AuditPage.js";
import { PlatformHealthPage } from "./features/admin/PlatformHealthPage.js";
import { UsersPage } from "./features/admin/UsersPage.js";
import { ChangePasswordPage } from "./features/auth/ChangePasswordPage.js";
import { LoginPage } from "./features/auth/LoginPage.js";
import { DeploymentDetailPage } from "./features/deployments/DeploymentDetailPage.js";
import { DeploymentsPage } from "./features/deployments/DeploymentsPage.js";
import { ObservabilityPage } from "./features/observability/ObservabilityPage.js";
import { OverviewPage } from "./features/overview/OverviewPage.js";
import { CreateProjectPage } from "./features/projects/CreateProjectPage.js";
import { ProjectListPage } from "./features/projects/ProjectListPage.js";
import { ProjectWorkspacePage } from "./features/workspace/ProjectWorkspacePage.js";
import { AppShell } from "./layouts/AppShell.js";
import { Button } from "./components/ui/button.js";

function NotFoundPage() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
      <div className="w-full max-w-md rounded-xl border border-line bg-surface p-8 text-center shadow-card">
        <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl bg-accent-soft text-accent-strong">
          <Compass className="size-6" aria-hidden="true" />
        </span>
        <p className="font-mono text-xs tracking-widest text-ink-faint uppercase">
          HTTP 404
        </p>
        <h1 className="mt-1.5 text-lg font-semibold text-ink">Page not found</h1>
        <p className="mt-2 text-sm text-ink-muted">
          That console page doesn't exist. Head back to your projects.
        </p>
        <Button asChild className="mt-6">
          <Link to="/admin">Go to overview</Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * StaticCloud console router (Phase 7.2). Public auth routes sit
 * outside the shell; everything under /admin is session-guarded, and
 * administration routes additionally require platform permissions.
 * The API remains the only enforcement point — guards are UX.
 */
export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AppProviders>
          <Routes>
            <Route path="/" element={<Navigate to="/admin" replace />} />
            <Route
              path="/admin/login"
              element={
                <PublicOnly>
                  <LoginPage />
                </PublicOnly>
              }
            />
            <Route
              path="/admin/change-password"
              element={
                <RequireAuth>
                  <ChangePasswordPage />
                </RequireAuth>
              }
            />
            <Route
              path="/admin"
              element={
                <RequireAuth>
                  <AppShell />
                </RequireAuth>
              }
            >
              <Route index element={<OverviewPage />} />
              <Route path="projects" element={<ProjectListPage />} />
              <Route path="projects/new" element={<CreateProjectPage />} />
              <Route path="projects/:projectId" element={<ProjectWorkspacePage />} />
              <Route
                path="projects/:projectId/deployments/:deploymentId"
                element={<DeploymentDetailPage />}
              />
              <Route path="deployments" element={<DeploymentsPage />} />
              <Route path="account" element={<AccountPage />} />
              <Route
                path="admin/health"
                element={
                  <RequirePlatform permission="perf.view">
                    <PlatformHealthPage />
                  </RequirePlatform>
                }
              />
              <Route
                path="admin/observability"
                element={
                  <RequirePlatform permission="observability.view">
                    <ObservabilityPage />
                  </RequirePlatform>
                }
              />
              <Route
                path="admin/users"
                element={
                  <RequirePlatform permission="users.create">
                    <UsersPage />
                  </RequirePlatform>
                }
              />
              <Route
                path="admin/audit"
                element={
                  <RequirePlatform permission="audit.view">
                    <AuditPage />
                  </RequirePlatform>
                }
              />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </AppProviders>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
