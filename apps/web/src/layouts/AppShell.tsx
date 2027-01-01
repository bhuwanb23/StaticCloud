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
  Rocket,
  ScrollText,
  Search,
  Sun,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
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
import { useProjects, useReadiness } from "../services/hooks.js";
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
];

const PROJECTS_ITEM: NavItem = {
  to: "/admin/projects",
  label: "Projects",
  icon: FolderGit2,
};

const DEPLOYMENTS_ITEM: NavItem = {
  to: "/admin/deployments",
  label: "Deployments",
  icon: Rocket,
};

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

function SidebarNav({
  collapsed,
  onNavigate,
  showPlatform,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
  showPlatform: boolean;
}) {
  const location = useLocation();
  const onProjectsRoute = location.pathname.startsWith("/admin/projects");
  // Deployment detail pages live under a project but belong to the
  // Deployments section in the sidebar (prototype behavior).
  const onDeploymentDetail = /^\/admin\/projects\/[^/]+\/deployments\/[^/]+/.test(
    location.pathname,
  );
  const onDeploymentsRoute =
    location.pathname === "/admin/deployments" || onDeploymentDetail;
  const onProjectsList = location.pathname === "/admin/projects";
  const statusParam = new URLSearchParams(location.search).get("status");
  const [projectsOpen, setProjectsOpen] = useState(onProjectsRoute);
  useEffect(() => {
    if (onProjectsRoute) setProjectsOpen(true);
  }, [onProjectsRoute]);

  const allProjects = useProjects({ page: 1, pageSize: 1 }, !collapsed);
  const activeProjects = useProjects(
    { page: 1, pageSize: 1, status: "active" },
    !collapsed,
  );
  const recoveryProjects = useProjects(
    { page: 1, pageSize: 1, status: "recovery_required" },
    !collapsed,
  );

  const linkClass = (isActive: boolean) =>
    cn(
      "group relative flex items-center gap-3 rounded-md px-3 py-2 text-[12px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
      collapsed && "justify-center px-0",
      isActive
        ? "bg-bg-subtle text-ink"
        : "text-ink-muted hover:bg-bg-subtle hover:text-ink",
    );

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const forcedActive = item.to === "/admin/deployments" ? onDeploymentsRoute : false;
    // Active state is computed here (same semantics NavLink uses) instead of
    // the function-className form: Radix TooltipTrigger's asChild Slot
    // stringifies a function className when cloning, which wiped every
    // Tailwind class off collapsed-rail links and broke their layout.
    const routeActive = item.end
      ? location.pathname === item.to
      : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
    const isActive = routeActive || forcedActive;
    const link = (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        aria-label={collapsed ? item.label : undefined}
        className={linkClass(isActive)}
        onClick={onNavigate}
      >
        {isActive && (
          <span
            className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full bg-ink"
            aria-hidden="true"
          />
        )}
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {!collapsed && <span className="truncate">{item.label}</span>}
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
          <p className="px-3 pb-1.5 pt-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
            {label}
          </p>
        )}
        {collapsed && <div className="mx-3 my-3 h-px bg-line" aria-hidden="true" />}
        {items.map(renderItem)}
      </div>
    ) : null;

  const projectChildren: Array<{
    to: string;
    label: string;
    active: boolean;
    count: number | undefined;
    pill?: boolean;
    danger?: boolean;
  }> = [
    {
      to: "/admin/projects",
      label: "All projects",
      active: onProjectsList && !statusParam,
      count: allProjects.data?.pagination.total,
      pill: true,
    },
    {
      to: "/admin/projects?status=active",
      label: "Active",
      active: onProjectsList && statusParam === "active",
      count: activeProjects.data?.pagination.total,
    },
    {
      to: "/admin/projects?status=recovery_required",
      label: "Recovery",
      active: onProjectsList && statusParam === "recovery_required",
      count: recoveryProjects.data?.pagination.total,
      danger: true,
    },
  ];

  return (
    <nav aria-label="Primary" className="flex-1 space-y-0 overflow-y-auto px-3 pb-4">
      <div className="space-y-1">
        {!collapsed && (
          <p className="px-3 pb-1.5 pt-4 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
            Workspace
          </p>
        )}
        {collapsed && <div className="mx-3 my-3 h-px bg-line" aria-hidden="true" />}
        {NAV_MAIN.map(renderItem)}
        {collapsed ? (
          renderItem(PROJECTS_ITEM)
        ) : (
          <>
            <button
              type="button"
              onClick={() => setProjectsOpen((value) => !value)}
              aria-expanded={projectsOpen}
              className={cn(linkClass(onProjectsRoute && !onDeploymentDetail), "w-full")}
            >
              {onProjectsRoute && !onDeploymentDetail && (
                <span
                  className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full bg-ink"
                  aria-hidden="true"
                />
              )}
              <FolderGit2 className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Projects</span>
              <ChevronDown
                className={cn(
                  "ml-auto size-4 shrink-0 transition-transform",
                  !projectsOpen && "-rotate-90",
                )}
                aria-hidden="true"
              />
            </button>
            {projectsOpen && (
              <div className="ml-11 space-y-0.5 pb-1">
                {projectChildren.map((child) => (
                  <NavLink
                    key={child.to}
                    to={child.to}
                    onClick={onNavigate}
                    className={cn(
                      "relative flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      child.active
                        ? "font-medium text-ink"
                        : "text-ink-muted hover:bg-bg-subtle hover:text-ink",
                    )}
                  >
                    {child.active && (
                      <span
                        className="absolute left-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-ink"
                        aria-hidden="true"
                      />
                    )}
                    <span className={cn(child.danger && "text-danger")}>
                      {child.label}
                      {!child.pill && child.count !== undefined && (
                        <>
                          {" "}
                          (<span className="tabular-nums">{child.count}</span>)
                        </>
                      )}
                    </span>
                    {child.pill && child.count !== undefined && (
                      <span className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-ink px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums dark:bg-lime dark:text-on-lime">
                        {child.count}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            )}
          </>
        )}
        {renderItem(DEPLOYMENTS_ITEM)}
      </div>
      {showPlatform && section("Platform", NAV_PLATFORM)}
    </nav>
  );
}

function ThemeToggleButton() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === "dark";
  const label = isDark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      aria-pressed={isDark}
      title={label}
      className="inline-flex size-9 items-center justify-center rounded-full border border-line bg-surface text-ink-muted transition-colors hover:border-line-strong hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
    >
      {isDark ? (
        <Sun className="size-4" aria-hidden="true" />
      ) : (
        <Moon className="size-4" aria-hidden="true" />
      )}
    </button>
  );
}

function ReadinessPill() {
  const { data, isError, isLoading } = useReadiness();
  const state = isLoading ? "checking" : isError || data?.status !== "ok" ? "down" : "ok";
  return (
    <span
      className="hidden items-center gap-2 rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-ink-muted md:inline-flex"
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
          className="flex items-center gap-2.5 rounded-full border border-line bg-surface py-1 pl-1 pr-2.5 text-[13px] transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring outline-none"
        >
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-full bg-ink font-display text-xs font-bold text-lime dark:bg-lime dark:text-on-lime"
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
          <span className="block text-[13px] font-medium text-ink">
            {user.displayName}
          </span>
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
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("sc-sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  // Drawer exit phase: keep the drawer mounted playing drawer-out /
  // fade-out, then unmount (animationend, with this timeout as fallback).
  const [drawerClosing, setDrawerClosing] = useState(false);
  const openMobile = () => {
    setDrawerClosing(false);
    setMobileOpen(true);
  };
  const closeMobile = () => setDrawerClosing(true);
  const finishDrawerClose = () => {
    setDrawerClosing(false);
    setMobileOpen(false);
  };
  useEffect(() => {
    if (!drawerClosing) return;
    const timer = setTimeout(finishDrawerClose, 260);
    return () => clearTimeout(timer);
     
  }, [drawerClosing]);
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
    closeMobile();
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
        className="h-10 w-full rounded-md border border-line bg-surface pl-9 pr-3 text-[13px] text-ink placeholder:text-ink-faint outline-none transition-colors hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-ring"
      />
    </form>
  );

  const sidebarBody = (isMobile: boolean): ReactNode => (
    <div className="flex h-full flex-col">
      <div
        className={cn(
          "flex items-center gap-2 px-5 pb-2 pt-5",
          collapsed && !isMobile && "justify-center px-2",
        )}
      >
        <Brand collapsed={collapsed && !isMobile} />
        {isMobile && (
          <button
            type="button"
            onClick={closeMobile}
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
        onNavigate={closeMobile}
      />
      {!isMobile && (
        <div className="border-t border-line p-3">
          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-ink-muted transition-colors hover:bg-bg-subtle hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none",
              collapsed ? "justify-center" : "justify-start",
            )}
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
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[80] focus:rounded-md focus:bg-accent-solid focus:px-3 focus:py-2 focus:text-sm focus:text-on-accent"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 hidden border-r border-line bg-surface transition-[width] duration-200 ease-expo-out lg:block",
          collapsed ? "w-[76px]" : "w-[232px]",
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
            className={cn(
              "absolute inset-0 bg-overlay",
              drawerClosing ? "animate-fade-out" : "animate-fade-in",
            )}
            onClick={closeMobile}
          />
          <aside
            onAnimationEnd={drawerClosing ? finishDrawerClose : undefined}
            className={cn(
              "absolute inset-y-0 left-0 w-72 border-r border-line bg-surface shadow-pop will-change-transform",
              drawerClosing ? "animate-drawer-out" : "animate-slide-up",
            )}
          >
            {sidebarBody(true)}
          </aside>
        </div>
      )}

      <div
        className={cn(
          "relative transition-[padding] duration-200 ease-expo-out",
          collapsed ? "lg:pl-[76px]" : "lg:pl-[232px]",
        )}
      >
        <header className="sticky top-0 z-30 border-b border-line bg-bg/75 backdrop-blur-md">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={openMobile}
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
              <ThemeToggleButton />
              <UserMenu />
            </div>
          </div>
          <div className="px-4 pb-3 sm:hidden">
            {searchField("mobile-project-search")}
          </div>
        </header>

        <main
          id="main-content"
          className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:py-6"
        >
          {/* Keyed by pathname so route changes glide in (page-in) while
              same-path tab switches are left to TabsContent's own anim. */}
          <div key={location.pathname} className="animate-page-in">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
