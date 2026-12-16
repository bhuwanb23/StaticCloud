import {
  Component,
  useEffect,
  useState,
  type ErrorInfo,
  type JSX,
  type ReactNode,
} from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import type { HealthResponse } from "@staticcloud/shared";
import { getReadiness } from "./api/client";
import "./styles.css";

function App(): JSX.Element {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Navigate replace to="/admin" />} />
          <Route element={<AdminShell />}>
            <Route path="/admin" element={<OverviewPage />} />
            <Route
              path="/admin/projects"
              element={<PlaceholderPage title="Projects" />}
            />
            <Route
              path="/admin/deployments"
              element={<PlaceholderPage title="Deployments" />}
            />
            <Route
              path="/admin/settings"
              element={<PlaceholderPage title="Settings" />}
            />
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

type ErrorBoundaryState = { hasError: boolean };

class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error("StaticCloud UI error", error, errorInfo);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="grid min-h-screen place-items-center bg-slate-950 px-6 text-center text-slate-100">
          <div>
            <p className="text-sm font-medium text-rose-300">
              Something went wrong
            </p>
            <h1 className="mt-2 text-3xl font-semibold">
              The dashboard needs to reload
            </h1>
            <button
              className="mt-5 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950"
              onClick={() => window.location.reload()}
              type="button"
            >
              Reload dashboard
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}

function AdminShell(): JSX.Element {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <Link className="text-lg font-semibold tracking-tight" to="/admin">
            StaticCloud
          </Link>
          <span className="rounded-full border border-emerald-500/30 px-3 py-1 text-xs text-emerald-300">
            Foundation
          </span>
        </div>
      </header>
      <div className="mx-auto flex max-w-6xl gap-8 px-6 py-8">
        <aside aria-label="Management navigation" className="w-44 shrink-0">
          <nav className="space-y-1">
            <NavigationLink to="/admin">Overview</NavigationLink>
            <NavigationLink to="/admin/projects">Projects</NavigationLink>
            <NavigationLink to="/admin/deployments">Deployments</NavigationLink>
            <NavigationLink to="/admin/settings">Settings</NavigationLink>
          </nav>
        </aside>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function NavigationLink({
  to,
  children,
}: {
  to: string;
  children: string;
}): JSX.Element {
  const location = useLocation();
  const isActive = location.pathname === to;

  return (
    <Link
      className={`block rounded-lg px-3 py-2 text-sm transition ${
        isActive
          ? "bg-slate-800 text-white"
          : "text-slate-400 hover:bg-slate-900 hover:text-slate-100"
      }`}
      to={to}
    >
      {children}
    </Link>
  );
}

function OverviewPage(): JSX.Element {
  const [readiness, setReadiness] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getReadiness()
      .then((result) => {
        if (active) {
          setReadiness(result);
        }
      })
      .catch((requestError: unknown) => {
        if (active) {
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Unable to reach the API",
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <section>
      <p className="mb-2 text-sm font-medium text-sky-300">Platform overview</p>
      <h1 className="text-3xl font-semibold tracking-tight">
        Build your hosting platform
      </h1>
      <p className="mt-3 max-w-2xl text-slate-400">
        The management foundation is ready. Project hosting and deployments will
        be added in later phases.
      </p>
      <div className="mt-8 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <h2 className="font-medium">API readiness</h2>
        {readiness ? (
          <p className="mt-2 text-sm text-emerald-300">
            {readiness.service} is {readiness.status}.
          </p>
        ) : error ? (
          <p className="mt-2 text-sm text-rose-300" role="alert">
            {error}
          </p>
        ) : (
          <p className="mt-2 text-sm text-slate-400" role="status">
            Checking API readiness…
          </p>
        )}
      </div>
    </section>
  );
}

function PlaceholderPage({ title }: { title: string }): JSX.Element {
  return (
    <section>
      <p className="mb-2 text-sm font-medium text-sky-300">
        Phase 1 foundation
      </p>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-3 text-slate-400">
        This workspace is reserved for the {title.toLowerCase()} module.
      </p>
    </section>
  );
}

function NotFoundPage(): JSX.Element {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 px-6 text-center text-slate-100">
      <div>
        <p className="text-sm font-medium text-sky-300">404</p>
        <h1 className="mt-2 text-3xl font-semibold">Page not found</h1>
        <Link
          className="mt-5 inline-block text-sm text-sky-300 hover:text-sky-200"
          to="/admin"
        >
          Return to overview
        </Link>
      </div>
    </main>
  );
}

export default App;
