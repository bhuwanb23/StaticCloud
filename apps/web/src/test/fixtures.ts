import { http, HttpResponse, type HttpHandler } from "msw";
import { vi } from "vitest";
import type {
  DeploymentMetadata,
  ProjectDetail,
  ProjectMetadata,
  ProjectSummary,
  PublicUser,
  ReleaseMetadata,
} from "@staticcloud/shared";

/**
 * Stateful session handlers (me + csrf + login + logout). The session
 * starts anonymous unless `initiallyLoggedIn` is set (existing cookie);
 * POST /login flips it on, POST /logout flips it off — mirroring the
 * real cookie lifecycle so boot/login redirects behave honestly.
 */
export function sessionHandlers(
  user: PublicUser,
  initiallyLoggedIn = false,
): HttpHandler[] {
  let loggedIn = initiallyLoggedIn;
  return [
    http.get("*/api/v1/auth/me", () =>
      loggedIn ? ok(user) : err("UNAUTHORIZED", "Authentication required", 401),
    ),
    http.get("*/api/v1/auth/csrf", () =>
      loggedIn
        ? ok({ csrfToken: "test-csrf-token" })
        : err("UNAUTHORIZED", "Authentication required", 401),
    ),
    http.post("*/api/v1/auth/login", () => {
      loggedIn = true;
      return ok({ user });
    }),
    http.post("*/api/v1/auth/logout", () => {
      loggedIn = false;
      return ok({ ok: true });
    }),
  ];
}

/** Success-envelope MSW response. */
export function ok(data: unknown, status = 200): ReturnType<typeof HttpResponse.json> {
  return HttpResponse.json({ ok: true, data, requestId: "req-test" }, { status });
}

/** Error-envelope MSW response matching the API contract. */
export function err(
  code: string,
  message: string,
  status: number,
  headers?: Record<string, string>,
): ReturnType<typeof HttpResponse.json> {
  return HttpResponse.json(
    { ok: false, error: { code, message, requestId: "req-test" } },
    { status, headers },
  );
}

const NOW = "2026-12-19T08:00:00.000Z";

export function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: "user_alice0001",
    username: "alice",
    displayName: "Alice Adams",
    email: "alice@example.com",
    platformRole: "user",
    status: "active",
    passwordChangeRequired: false,
    createdBy: null,
    createdAt: NOW,
    lastLoginAt: NOW,
    passwordChangedAt: NOW,
    lockedUntil: null,
    revision: 3,
    ...overrides,
  };
}

export function makeProjectSummary(
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    id: "proj_alpha0001",
    name: "Alpha Site",
    slug: "alpha",
    status: "active",
    storageStatus: "ready",
    ownerId: "user_alice0001",
    activeReleaseId: "rel_alpha0001",
    framework: "vite",
    description: "Marketing site",
    createdAt: NOW,
    updatedAt: NOW,
    revision: 4,
    publishedUrl: "https://staticcloud.example/sites/alpha/",
    ...overrides,
  };
}

export function makeProjectMetadata(
  overrides: Partial<ProjectMetadata> = {},
): ProjectMetadata {
  return {
    schemaVersion: 1,
    id: "proj_alpha0001",
    name: "Alpha Site",
    slug: "alpha",
    description: "Marketing site",
    status: "ready",
    ownerId: "user_alice0001",
    activeReleaseId: "rel_alpha0001",
    createdAt: NOW,
    updatedAt: NOW,
    framework: "vite",
    visibility: "public",
    revision: 4,
    ...overrides,
  };
}

export function makeProjectDetail(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    project: makeProjectMetadata(),
    lifecycle: "active",
    storageStatus: "ready",
    availability: "live",
    revision: 4,
    activeRelease: {
      id: "rel_alpha0001",
      status: "published",
      fileCount: 12,
      totalBytes: 204_800,
      createdAt: NOW,
      publishedAt: NOW,
    },
    latestDeployment: null,
    storageUsage: {
      diskBytes: 10 * 1024 * 1024,
      reservedBytes: 0,
      projectQuotaBytes: 250 * 1024 * 1024,
      maxRetainedReleases: 10,
    },
    ownership: { ownerId: "user_alice0001", collaborators: [] },
    publishedUrl: "https://staticcloud.example/sites/alpha/",
    ...overrides,
  };
}

export function makeDeployment(
  overrides: Partial<DeploymentMetadata> = {},
): DeploymentMetadata {
  return {
    schemaVersion: 1,
    id: "dep_alpha0001",
    projectId: "proj_alpha0001",
    initiatedBy: "user_alice0001",
    status: "queued",
    startedAt: NOW,
    completedAt: null,
    resultingReleaseId: null,
    failureCode: null,
    operationId: "op_alpha0001",
    kind: "deploy",
    archiveBytes: 102_400,
    revision: 1,
    ...overrides,
  };
}

export function makeRelease(overrides: Partial<ReleaseMetadata> = {}): ReleaseMetadata {
  return {
    schemaVersion: 1,
    id: "rel_alpha0001",
    projectId: "proj_alpha0001",
    status: "published",
    manifestHash: "a".repeat(64),
    fileCount: 12,
    totalBytes: 204_800,
    createdAt: NOW,
    publishedAt: NOW,
    createdBy: "user_alice0001",
    deploymentId: "dep_alpha0001",
    sequence: 1,
    revision: 2,
    ...overrides,
  };
}

/** Paginated-data payload helper (`{ items, pagination }` inside envelope). */
export function paginated<T>(items: T[], page = 1, pageSize = 20) {
  return {
    items,
    pagination: {
      page,
      pageSize,
      total: items.length,
      totalPages: items.length === 0 ? 0 : Math.ceil(items.length / pageSize),
    },
  };
}

/**
 * Minimal controllable XMLHttpRequest fake for upload tests: records
 * instances and lets the test drive progress/completion explicitly.
 */
export class FakeXHR {
  static instances: FakeXHR[] = [];

  static install(): { instances: FakeXHR[]; restore: () => void } {
    FakeXHR.instances = [];
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    return {
      instances: FakeXHR.instances,
      restore: () => {
        vi.unstubAllGlobals();
      },
    };
  }

  static latest(): FakeXHR {
    const instance = FakeXHR.instances[FakeXHR.instances.length - 1];
    if (!instance) throw new Error("No FakeXHR instance captured");
    return instance;
  }

  url = "";
  method = "";
  headers = new Map<string, string>();
  withCredentials = false;
  timeout = 0;
  status = 0;
  responseText = "";
  sentBody: FormData | null = null;
  aborted = false;
  upload: {
    onprogress:
      | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void)
      | null;
  } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXHR.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers.set(name.toLowerCase(), value);
  }

  send(body: FormData): void {
    this.sentBody = body;
  }

  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }

  /** Fire an upload progress event at the given percent (0–100). */
  progress(percent: number): void {
    const file = this.sentBody?.get("file") as File | null;
    const total = file?.size ?? 100;
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded: (percent / 100) * total,
      total,
    });
  }

  /** Complete the request with a JSON envelope body. */
  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }

  respondOkEnveloped(data: unknown, status = 202): void {
    this.respond(status, { ok: true, data, requestId: "req-upload" });
  }
}
