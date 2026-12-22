import {
  Activity,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  CircleUserRound,
  FolderGit2,
  Gauge,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  ScrollText,
  Search,
  Sun,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useAuth } from "../app/auth.js";
import { useTheme } from "../app/theme.js";
import { Brand } from "../components/brand.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip.js";
import { useReadiness } from "../services/hooks.js";
import { isPlatformAdmin, PLATFORM_ROLE_LABEL } from "../lib/permissions.js";
import { cn, initials } from "../lib/utils.js";

type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  adminOnly?: boolean;
};

const NAV_MAIN: NavItem[] = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/admin/projects", label: "Projects", icon: FolderGit2 },
];

const NAV_PLATFORM: NavItem[] = [
  {
    to: "/admin/admin/observability",
    label: "Observability",
    icon: Gauge,
    adminOnly: true,
  },
  {
    to: "/admin/admin/health",
    label: "Platform health",
    icon: Activity,
    adminOnly: true,
  },
  { to: "/admin/admin/users", label: "Users", icon: Users, adminOnly: true },
  { to: "/admin/admin/audit", label: "Audit log", icon: ScrollText, adminOnly: true },
];

const NAV_ACCOUNT: NavItem[] = [
  { to: "/admin/account", label: "Account", icon: CircleUserRound },
];

function SidebarNav({
  collapsed,
  onNavigate,
  showPlatform,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
  showPlatform: boolean;
}) {
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      "group relative flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
      collapsed && "justify-center px-0",
      isActive
        ? "bg-accent-soft text-accent-strong"
        : "text-ink-muted hover:bg-surface-2 hover:text-ink",
    );

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const link = (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        className={linkClass}
        onClick={onNavigate}
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span
                className="absolute left-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent"
                aria-hidden="true"
              />
            )}
            <Icon className="size-[18px] shrink-0" aria-hidden="true" />
            {!collapsed && <span className="truncate">{item.label}</span>}
          </>
        )}
      </NavLink>
    );
    return collapsed ? (
      <Tooltip key={item.to}>
        <TooltipTrigger asChild>{link}</TooltipTrigger>
        <TooltipContent side="right">{item.label}</TooltipContent>
      </Tooltip>
    ) : (
      link
    );
  };

  const section = (label: string, items: NavItem[]) =>
    items.length > 0 ? (
      <div className="space-y-1">
        {!collapsed && (
          <p className="px-3 pb-1.5 pt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
            {label}
          </p>
        )}
        {collapsed && <div className="mx-3 my-3 h-px bg-line" aria-hidden="true" />}
        {items.map(renderItem)}
      </div>
    ) : null;

  return (
    <nav aria-label="Primary" className="flex-1 space-y-0 overflow-y-auto px-3 pb-4">
      {section("Workspace", NAV_MAIN)}
      {showPlatform && section("Platform", NAV_PLATFORM)}
      {section("Preferences", NAV_ACCOUNT)}
    </nav>
  );
}

function ReadinessPill() {
  const { data, isError, isLoading } = useReadiness();
  const state = isLoading ? "checking" : isError || data?.status !== "ok" ? "down" : "ok";
  return (
    <span
      className="hidden items-center gap-2 rounded-full border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-muted md:inline-flex"
      title={data ? `API ${data.status} · v${data.version}` : "API readiness"}
    >
      <span
        className={cn(
          "size-2 rounded-full",
          state === "ok" && "bg-success",
          state === "down" && "bg-danger",
          state === "checking" && "bg-warning animate-pulse-soft",
        )}
        aria-hidden="true"
      />
      {state === "ok"
        ? "API operational"
        : state === "down"
          ? "API degraded"
          : "Checking API…"}
    </span>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-2.5 rounded-full border border-line bg-surface-2 py-1 pl-1 pr-2.5 text-sm transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring outline-none"
        >
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-full bg-[var(--gradient-brand)] text-xs font-semibold text-white"
          >
            {initials(user.displayName)}
          </span>
          <span className="hidden max-w-36 truncate font-medium text-ink sm:block">
            <span className="sr-only">Account menu for </span>
            {user.displayName}
          </span>
          <ChevronDown className="size-4 text-ink-faint" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="normal-case tracking-normal">
          <span className="block text-sm font-medium text-ink">{user.displayName}</span>
          <span className="block font-mono text-xs font-normal text-ink-faint">
            @{user.username}
          </span>
          <span className="mt-1 block text-xs font-normal text-ink-muted">
            {PLATFORM_ROLE_LABEL[user.platformRole]}
            {user.passwordChangeRequired ? " · password change required" : ""}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate("/admin/account")}>
          <CircleUserRound aria-hidden="true" /> Your account
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/admin/change-password")}>
          <KeyRound aria-hidden="true" /> Change password
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            void logout();
          }}
        >
          <LogOut aria-hidden="true" /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell() {
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("sc-sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [search, setSearch] = useState("");
  const showPlatform = isPlatformAdmin(user);

  useEffect(() => {
    try {
      window.localStorage.setItem("sc-sidebar-collapsed", collapsed ? "1" : "0");
    } catch {
      // non-fatal
    }
  }, [collapsed]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    const query = search.trim();
    navigate(
      query ? `/admin/projects?search=${encodeURIComponent(query)}` : "/admin/projects",
    );
    setMobileOpen(false);
  };

  const searchField = (id: string) => (
    <form onSubmit={submitSearch} role="search" className="relative w-full">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
        aria-hidden="true"
      />
      <input
        id={id}
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search projects…"
        aria-label="Search projects"
        className="h-9 w-full rounded-md border border-line bg-surface-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink-faint outline-none transition-colors hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-ring"
      />
    </form>
  );

  const sidebarBody = (isMobile: boolean): ReactNode => (
    <div
      className="flex h-full flex-col"
      style={{ backgroundImage: "var(--gradient-sidebar)" }}
    >
      <div
        className={cn(
          "flex items-center gap-2 px-4 pb-2 pt-5",
          collapsed && !isMobile && "justify-center px-2",
        )}
      >
        <Brand collapsed={collapsed && !isMobile} />
        {isMobile && (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="ml-auto inline-flex size-8 items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        )}
      </div>
      <SidebarNav
        collapsed={collapsed && !isMobile}
        showPlatform={showPlatform}
        onNavigate={() => setMobileOpen(false)}
      />
      {!isMobile && (
        <div className="border-t border-line p-3">
          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-sm text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
          >
            {collapsed ? (
              <ChevronsRight className="size-4" aria-hidden="true" />
            ) : (
              <>
                <ChevronsLeft className="size-4" aria-hidden="true" /> Collapse
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="relative min-h-dvh bg-bg">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-80"
        style={{
          backgroundImage:
            "radial-gradient(56rem 22rem at 18% -8%, color-mix(in srgb, var(--accent) 14%, transparent), transparent 65%), radial-gradient(44rem 20rem at 85% -10%, color-mix(in srgb, #d946ef 8%, transparent), transparent 60%)",
        }}
      />
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[80] focus:rounded-md focus:bg-accent-solid focus:px-3 focus:py-2 focus:text-sm focus:text-on-accent"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 hidden border-r border-line bg-surface/85 backdrop-blur-md transition-[width] duration-200 lg:block",
          collapsed ? "w-[76px]" : "w-[260px]",
        )}
      >
        {sidebarBody(false)}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
        >
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-overlay animate-fade-in"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-72 border-r border-line bg-surface shadow-pop animate-slide-up">
            {sidebarBody(true)}
          </aside>
        </div>
      )}

      <div
        className={cn(
          "relative transition-[padding] duration-200",
          collapsed ? "lg:pl-[76px]" : "lg:pl-[260px]",
        )}
      >
        <header className="sticky top-0 z-30 border-b border-line bg-bg/75 backdrop-blur-md">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
              className="inline-flex size-9 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none lg:hidden"
            >
              <Menu className="size-5" aria-hidden="true" />
            </button>
            <span className="lg:hidden">
              <Brand />
            </span>
            <div className="hidden max-w-md flex-1 sm:block">
              {searchField("global-project-search")}
            </div>
            <div className="ml-auto flex items-center gap-2.5">
              <ReadinessPill />
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={
                  theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
                }
                className="inline-flex size-9 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-muted transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
              >
                {theme === "dark" ? (
                  <Sun className="size-[18px]" aria-hidden="true" />
                ) : (
                  <Moon className="size-[18px]" aria-hidden="true" />
                )}
              </button>
              <UserMenu />
            </div>
          </div>
          <div className="px-4 pb-3 sm:hidden">
            {searchField("mobile-project-search")}
          </div>
        </header>

        <main
          id="main-content"
          className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
