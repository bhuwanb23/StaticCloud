import {
  ChevronRight,
  FolderGit2,
  LayoutGrid,
  Plus,
  Search,
  SearchX,
  Table2,
} from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ProjectLifecycleState } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Input } from "../../components/ui/input.js";
import { NativeSelect } from "../../components/ui/input.js";
import { Pagination } from "../../components/ui/pagination.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { hasPlatformPermission } from "../../lib/permissions.js";
import { PROJECT_LIFECYCLE_META } from "../../lib/status.js";
import { cn, formatRelativeTime } from "../../lib/utils.js";
import { useProjects } from "../../services/hooks.js";
import type { ListProjectsParams } from "../../services/projects.js";
import { LiveUrlActions, ProjectAvatar, ProjectStatusBadge } from "./project-bits.js";

const STATUS_OPTIONS: Array<ProjectLifecycleState | ""> = [
  "",
  "active",
  "draft",
  "disabled",
  "archived",
  "suspended",
  "recovery_required",
];

const SORT_OPTIONS: Array<{
  value: string;
  label: string;
  params: Pick<ListProjectsParams, "sortBy" | "sortOrder">;
}> = [
  {
    value: "updated-desc",
    label: "Recently updated",
    params: { sortBy: "updatedAt", sortOrder: "desc" },
  },
  {
    value: "updated-asc",
    label: "Least recently updated",
    params: { sortBy: "updatedAt", sortOrder: "asc" },
  },
  {
    value: "created-desc",
    label: "Newest first",
    params: { sortBy: "createdAt", sortOrder: "desc" },
  },
  { value: "name-asc", label: "Name A–Z", params: { sortBy: "name", sortOrder: "asc" } },
  {
    value: "name-desc",
    label: "Name Z–A",
    params: { sortBy: "name", sortOrder: "desc" },
  },
];

const PAGE_SIZE = 12;

function useViewMode() {
  const [view, setView] = useState<"grid" | "table">(() => {
    try {
      return window.localStorage.getItem("sc-projects-view") === "grid"
        ? "grid"
        : "table";
    } catch {
      return "table";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("sc-projects-view", view);
    } catch {
      // non-fatal
    }
  }, [view]);
  return [view, setView] as const;
}

export function ProjectListPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useViewMode();

  const urlSearch = searchParams.get("search") ?? "";
  const [searchInput, setSearchInput] = useState(urlSearch);
  const statusParam = (searchParams.get("status") ?? "") as ProjectLifecycleState | "";
  const sortValue = searchParams.get("sort") ?? "updated-desc";
  const page = Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1);

  // Debounce the search box into the URL (and reset paging on change).
  useEffect(() => {
    if (searchInput === urlSearch) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      if (searchInput.trim()) next.set("search", searchInput.trim());
      else next.delete("search");
      next.delete("page");
      setSearchParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const sort =
    SORT_OPTIONS.find((option) => option.value === sortValue) ?? SORT_OPTIONS[0];
  const params: ListProjectsParams = useMemo(
    () => ({
      page,
      pageSize: PAGE_SIZE,
      ...(statusParam ? { status: statusParam } : {}),
      ...(urlSearch ? { search: urlSearch } : {}),
      sortBy: sort?.params.sortBy,
      sortOrder: sort?.params.sortOrder,
    }),
    [page, statusParam, urlSearch, sort],
  );

  const query = useProjects(params);
  const items = query.data?.items ?? [];
  const pagination = query.data?.pagination;
  const canCreate = hasPlatformPermission(user, "projects.create");
  const hasFilters = Boolean(urlSearch || statusParam);

  const updateParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next);
  };

  const clearFilters = () => {
    setSearchInput("");
    setSearchParams({}, { replace: true });
  };

  const viewToggleButton = (
    mode: "grid" | "table",
    Icon: typeof LayoutGrid,
    label: string,
  ) => (
    <button
      type="button"
      aria-pressed={view === mode}
      aria-label={label}
      onClick={() => setView(mode)}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        view === mode
          ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
          : "text-ink-muted hover:bg-bg-subtle hover:text-ink",
      )}
    >
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );

  return (
    <div className="flex flex-col gap-5 animate-fade-in">
      <section className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-[28px] font-bold leading-tight tracking-tight text-ink">
            Projects
          </h1>
          <p className="text-sm text-ink-muted">
            {pagination
              ? `${pagination.total} project${pagination.total === 1 ? "" : "s"}${hasFilters ? " match your filters" : " you can access"}`
              : "Everything you can deploy and manage"}
          </p>
        </div>
        {canCreate && (
          <Button asChild size="lg" className="h-10">
            <Link to="/admin/projects/new">
              <Plus aria-hidden="true" /> New project
            </Link>
          </Button>
        )}
      </section>

      <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search by name, slug or description…"
            aria-label="Search projects"
            className="h-11 pl-9"
          />
        </div>
        <NativeSelect
          aria-label="Filter by status"
          value={statusParam}
          onChange={(event) =>
            updateParams({ status: event.target.value || undefined, page: undefined })
          }
          className="h-11 sm:w-44"
        >
          <option value="">All statuses</option>
          {STATUS_OPTIONS.filter(Boolean).map((status) => (
            <option key={status} value={status}>
              {PROJECT_LIFECYCLE_META[status as ProjectLifecycleState].label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Sort projects"
          value={sortValue}
          onChange={(event) =>
            updateParams({ sort: event.target.value, page: undefined })
          }
          className="h-11 sm:w-52"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
        <div
          className="flex items-center gap-1 self-start rounded-md border border-line bg-surface p-1 sm:self-center"
          role="group"
          aria-label="View mode"
        >
          {viewToggleButton("grid", LayoutGrid, "Grid view")}
          {viewToggleButton("table", Table2, "Table view")}
        </div>
      </div>

      {query.isLoading ? (
        <div
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
          aria-label="Loading projects"
        >
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="rounded-xl border border-line bg-surface p-5">
              <div className="flex items-center gap-3">
                <Skeleton className="size-11 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
              <Skeleton className="mt-4 h-3.5 w-full" />
              <Skeleton className="mt-5 h-5 w-24" />
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        hasFilters ? (
          <EmptyState
            icon={SearchX}
            title="No projects match"
            description="Try a different search term or clear the filters to see everything you can access."
            action={
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={FolderGit2}
            title="No projects yet"
            description="Create your first project, upload a ZIP of your built site, and it goes live at a clean /sites/<slug>/ URL."
            action={
              canCreate ? (
                <Button asChild>
                  <Link to="/admin/projects/new">
                    <Plus aria-hidden="true" /> Create your first project
                  </Link>
                </Button>
              ) : undefined
            }
          />
        )
      ) : view === "grid" ? (
        <div
          className={cn(
            "grid gap-4 sm:grid-cols-2 xl:grid-cols-3",
            query.isFetching && "opacity-70",
          )}
          aria-busy={query.isFetching}
        >
          {items.map((project, index) => (
            <Link
              key={project.id}
              to={`/admin/projects/${project.id}`}
              style={{ "--i": Math.min(index, 6) } as CSSProperties}
              className="group flex animate-rise flex-col rounded-xl border border-line bg-surface p-5 transition-[color,background-color,box-shadow] duration-200 ease-expo-out outline-none hover:bg-bg-subtle hover:shadow-pop focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex items-start gap-3">
                <ProjectAvatar name={project.name} seed={project.slug} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-[15px] font-semibold text-ink group-hover:text-accent-strong">
                    {project.name}
                  </h2>
                  <p className="truncate font-mono text-xs text-ink-faint">
                    /sites/{project.slug}/
                  </p>
                </div>
                {project.publishedUrl && (
                  <LiveUrlActions url={project.publishedUrl} compact />
                )}
              </div>
              <p className="mt-3 line-clamp-2 min-h-10 text-sm text-ink-muted">
                {project.description ?? "No description yet."}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <ProjectStatusBadge status={project.status} />
                {project.framework && (
                  <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-ink-muted">
                    {project.framework}
                  </span>
                )}
              </div>
              <p className="mt-4 border-t border-line pt-3 text-xs text-ink-faint">
                Updated {formatRelativeTime(project.updatedAt)}
              </p>
            </Link>
          ))}
        </div>
      ) : (
        <div
          aria-busy={query.isFetching}
          className={cn(query.isFetching && "opacity-70")}
        >
          <Table>
            <TableHeader className="bg-bg-subtle">
              <TableRow className="hover:bg-bg-subtle">
                <TableHead>Project</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell">Framework</TableHead>
                <TableHead className="hidden lg:table-cell">Updated</TableHead>
                <TableHead className="text-right">Live</TableHead>
                <TableHead className="w-10" aria-label="" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((project, index) => (
                <TableRow
                  key={project.id}
                  style={{ "--i": Math.min(index, 6) } as CSSProperties}
                  className="cursor-pointer animate-rise hover:bg-bg-subtle"
                  onClick={() => navigate(`/admin/projects/${project.id}`)}
                >
                  <TableCell>
                    <Link
                      to={`/admin/projects/${project.id}`}
                      className="group flex items-center gap-3 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
                    >
                      <ProjectAvatar
                        name={project.name}
                        seed={project.slug}
                        className="size-9 text-xs"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink group-hover:text-accent-strong">
                          {project.name}
                        </span>
                        <span className="block truncate font-mono text-xs text-ink-faint">
                          /sites/{project.slug}/
                        </span>
                      </span>
                    </Link>
                  </TableCell>
                  <TableCell>
                    <ProjectStatusBadge status={project.status} />
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs text-ink-muted md:table-cell">
                    {project.framework ?? "—"}
                  </TableCell>
                  <TableCell className="hidden text-ink-muted lg:table-cell">
                    {formatRelativeTime(project.updatedAt)}
                  </TableCell>
                  <TableCell className="text-right">
                    {project.publishedUrl ? (
                      <LiveUrlActions url={project.publishedUrl} compact />
                    ) : (
                      <span className="text-xs text-ink-faint">—</span>
                    )}
                  </TableCell>
                  <TableCell className="w-10 pr-3">
                    <ChevronRight className="size-4 text-ink-faint" aria-hidden="true" />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {pagination && pagination.totalPages > 1 && (
        <Pagination
          page={pagination.page}
          totalPages={pagination.totalPages}
          onPageChange={(next) => updateParams({ page: String(next) })}
          summary={`Showing ${(pagination.page - 1) * pagination.pageSize + 1}–${Math.min(pagination.total, pagination.page * pagination.pageSize)} of ${pagination.total}`}
        />
      )}
    </div>
  );
}
