import { cp } from "node:fs/promises";
import path from "node:path";
import {
  deploymentMetadataSchema,
  ownershipMetadataSchema,
  projectMetadataSchema,
  releaseMetadataSchema,
  userMetadataSchema,
  type DeploymentMetadata,
  type OwnershipMetadata,
  type ProjectMetadata,
  type ReleaseMetadata,
  type UserMetadata,
} from "@staticcloud/shared";
import type { StorageServices } from "../storage/index.js";

/**
 * Metadata consistency service (Phase 11.4, REL-04).
 *
 * Verifies every cross-record relationship of blueprint §11.4.1 over
 * the file-per-record metadata tree and classifies findings:
 *
 * - deterministic — safely auto-repairable (rebuild usage, clear a
 *   dangling informational link)
 * - recoverable — repairable from authoritative sibling records
 *   (rebuild a missing ownership record from the project record)
 * - ambiguous — data is preserved and quarantined for review; never
 *   auto-repaired, never auto-deleted
 * - critical — authoritative state is broken (dangling active-release
 *   reference, duplicate slug); hosting for the project is unsafe
 * - irrecoverable — a record cannot even be parsed; only a restore
 *   from backup/export can fix it
 *
 * Hard rules (§11.4.4): never auto-create an owner, never auto-select
 * a previous release for a missing active release. Repairs run only
 * when explicitly requested (`repair: true`); the boot-time pass is
 * read-only (lightweight checks, no disk scans — §11.2.4).
 */

export type IntegrityFindingKind =
  "deterministic" | "recoverable" | "ambiguous" | "critical" | "irrecoverable";

export interface IntegrityFinding {
  kind: IntegrityFindingKind;
  category: string;
  subject: string;
  message: string;
}

export type MetadataRepairAction =
  | { type: "rebuild-ownership"; projectId: string }
  | { type: "clear-release-deployment"; releaseId: string }
  | { type: "quarantine-release"; projectId: string; releaseId: string }
  | { type: "reconcile-usage"; projectId: string };

export interface MetadataRecords {
  projects: ProjectMetadata[];
  releases: ReleaseMetadata[];
  deployments: DeploymentMetadata[];
  ownerships: OwnershipMetadata[];
  users: UserMetadata[];
  /** Files that failed to load, classified by the loader. */
  unparseable: Array<{ kind: string; file: string; message: string }>;
}

export interface MetadataIntegrityReport {
  generatedAt: string;
  durationMs: number;
  counts: {
    projects: number;
    releases: number;
    deployments: number;
    ownerships: number;
    users: number;
    unparseable: number;
  };
  findings: IntegrityFinding[];
  /** Human-readable repair outcomes (empty unless repair ran). */
  repaired: string[];
  hasCritical: boolean;
}

interface CoreResult {
  findings: IntegrityFinding[];
  repairs: MetadataRepairAction[];
}

/**
 * Pure relationship verification over already-loaded records. Used by
 * the live service and by restore validation over staged records.
 */
export function verifyMetadataRecords(records: MetadataRecords): CoreResult {
  const findings: IntegrityFinding[] = [];
  const repairs: MetadataRepairAction[] = [];
  const add = (finding: IntegrityFinding, repair?: MetadataRepairAction): void => {
    findings.push(finding);
    if (repair) repairs.push(repair);
  };

  for (const bad of records.unparseable) {
    add({
      kind: "irrecoverable",
      category: "record-unparseable",
      subject: bad.file,
      message: `${bad.kind} record ${bad.file}: ${bad.message}`,
    });
  }

  const usersById = new Map(records.users.map((u) => [u.id, u]));
  const projectsById = new Map(records.projects.map((p) => [p.id, p]));
  const releasesById = new Map(records.releases.map((r) => [r.id, r]));
  const deploymentsById = new Map(records.deployments.map((d) => [d.id, d]));
  const ownershipByProject = new Map(records.ownerships.map((o) => [o.projectId, o]));

  // Slug uniqueness (project IDs are filenames, hence unique already).
  const bySlug = new Map<string, ProjectMetadata[]>();
  for (const project of records.projects) {
    const group = bySlug.get(project.slug) ?? [];
    group.push(project);
    bySlug.set(project.slug, group);
  }
  for (const [slug, group] of bySlug) {
    if (group.length > 1) {
      for (const project of group) {
        add({
          kind: "critical",
          category: "duplicate-slug",
          subject: project.id,
          message: `Slug "${slug}" is shared by ${group.length} projects`,
        });
      }
    }
  }

  for (const project of records.projects) {
    if (!usersById.has(project.ownerId)) {
      add({
        kind: "ambiguous",
        category: "owner-unresolved",
        subject: project.id,
        message: `Project owner ${project.ownerId} has no user record (never auto-created; reassign or restore, RB-04)`,
      });
    }

    const ownership = ownershipByProject.get(project.id);
    if (!ownership) {
      if (usersById.has(project.ownerId)) {
        add(
          {
            kind: "recoverable",
            category: "ownership-missing",
            subject: project.id,
            message: "Ownership record missing; rebuildable from the project record",
          },
          { type: "rebuild-ownership", projectId: project.id },
        );
      }
    } else {
      if (ownership.ownerId !== project.ownerId) {
        add({
          kind: "ambiguous",
          category: "ownership-mismatch",
          subject: project.id,
          message: `Ownership owner ${ownership.ownerId} differs from project owner ${project.ownerId}`,
        });
      }
      for (const collaborator of ownership.collaborators) {
        if (!usersById.has(collaborator.userId)) {
          add({
            kind: "ambiguous",
            category: "member-unresolved",
            subject: `${project.id}:${collaborator.userId}`,
            message: "Collaborator has no user record",
          });
        }
      }
    }

    if (project.activeReleaseId) {
      const active = releasesById.get(project.activeReleaseId);
      if (!active) {
        add({
          kind: "critical",
          category: "active-release-missing",
          subject: project.id,
          message: `Active release ${project.activeReleaseId} has no release record`,
        });
      } else if (active.projectId !== project.id) {
        add({
          kind: "critical",
          category: "active-release-wrong-project",
          subject: project.id,
          message: `Active release ${active.id} belongs to project ${active.projectId}`,
        });
      } else if (active.status === "deleted") {
        add({
          kind: "critical",
          category: "active-release-deleted",
          subject: project.id,
          message: `Active release ${active.id} is marked deleted`,
        });
      }
    }
  }

  for (const release of records.releases) {
    if (!projectsById.has(release.projectId)) {
      add(
        {
          kind: "ambiguous",
          category: "orphan-release",
          subject: release.id,
          message: `Release project ${release.projectId} has no project record; directory quarantined for review`,
        },
        {
          type: "quarantine-release",
          projectId: release.projectId,
          releaseId: release.id,
        },
      );
      continue;
    }
    if (release.deploymentId && !deploymentsById.has(release.deploymentId)) {
      add(
        {
          kind: "deterministic",
          category: "release-deployment-missing",
          subject: release.id,
          message: `Creating deployment ${release.deploymentId} has no record; link is informational and safely cleared`,
        },
        { type: "clear-release-deployment", releaseId: release.id },
      );
    }
    if (!usersById.has(release.createdBy)) {
      add({
        kind: "ambiguous",
        category: "release-creator-missing",
        subject: release.id,
        message: `Release creator ${release.createdBy} has no user record`,
      });
    }
  }

  for (const deployment of records.deployments) {
    if (!projectsById.has(deployment.projectId)) {
      add({
        kind: "ambiguous",
        category: "orphan-deployment",
        subject: deployment.id,
        message: `Deployment project ${deployment.projectId} has no project record`,
      });
    }
    if (!usersById.has(deployment.initiatedBy)) {
      add({
        kind: "ambiguous",
        category: "deployment-initiator-missing",
        subject: deployment.id,
        message: `Deployment initiator ${deployment.initiatedBy} has no user record`,
      });
    }
    if (
      deployment.resultingReleaseId &&
      !releasesById.has(deployment.resultingReleaseId)
    ) {
      add({
        kind: "ambiguous",
        category: "deployment-release-missing",
        subject: deployment.id,
        message: `Resulting release ${deployment.resultingReleaseId} has no release record`,
      });
    }
  }

  for (const ownership of records.ownerships) {
    if (!projectsById.has(ownership.projectId)) {
      add({
        kind: "ambiguous",
        category: "orphan-ownership",
        subject: ownership.projectId,
        message: "Ownership record has no project record",
      });
    }
  }

  return { findings, repairs };
}

const KIND_DIRS = [
  { kind: "project", dir: ["metadata", "projects"], schema: projectMetadataSchema },
  { kind: "release", dir: ["metadata", "releases"], schema: releaseMetadataSchema },
  {
    kind: "deployment",
    dir: ["metadata", "deployments"],
    schema: deploymentMetadataSchema,
  },
  { kind: "ownership", dir: ["metadata", "ownership"], schema: ownershipMetadataSchema },
  { kind: "user", dir: ["metadata", "users"], schema: userMetadataSchema },
] as const;

export class MetadataIntegrityService {
  readonly #storage: StorageServices;
  #lastReport: MetadataIntegrityReport | null = null;

  constructor(storage: StorageServices) {
    this.#storage = storage;
  }

  get lastReport(): MetadataIntegrityReport | null {
    return this.#lastReport;
  }

  /**
   * Load every metadata record, collecting (not throwing on) bad
   * files. `prefixSegments` addresses a staged tree under the same
   * storage root (restore validation, §11.8).
   */
  async loadRecords(prefixSegments: readonly string[] = []): Promise<MetadataRecords> {
    const filesystem = this.#storage.filesystem;
    const loaded: Record<string, unknown[]> = {
      project: [],
      release: [],
      deployment: [],
      ownership: [],
      user: [],
    };
    const unparseable: MetadataRecords["unparseable"] = [];

    for (const { kind, dir, schema } of KIND_DIRS) {
      const absDir = filesystem.resolveFromRoot(...prefixSegments, ...dir);
      if (!(await filesystem.exists(absDir))) continue;
      for (const name of await filesystem.listNames(absDir)) {
        if (name.startsWith(".tmp-")) continue;
        if (!name.endsWith(".json")) {
          unparseable.push({
            kind,
            file: name,
            message: "unexpected non-JSON file in metadata directory",
          });
          continue;
        }
        const expectedId = name.slice(0, -".json".length);
        let parsed: unknown;
        try {
          parsed = JSON.parse(await filesystem.readText(path.join(absDir, name)));
        } catch (error) {
          unparseable.push({ kind, file: name, message: String(error) });
          continue;
        }
        const result = schema.safeParse(parsed);
        if (!result.success) {
          unparseable.push({
            kind,
            file: name,
            message: "schema validation failed",
          });
          continue;
        }
        const recordId =
          kind === "ownership"
            ? (result.data as OwnershipMetadata).projectId
            : (result.data as { id: string }).id;
        if (recordId !== expectedId) {
          unparseable.push({
            kind,
            file: name,
            message: `identity mismatch (record id ${recordId})`,
          });
          continue;
        }
        loaded[kind]!.push(result.data);
      }
    }

    return {
      projects: loaded.project as ProjectMetadata[],
      releases: loaded.release as ReleaseMetadata[],
      deployments: loaded.deployment as DeploymentMetadata[],
      ownerships: loaded.ownership as OwnershipMetadata[],
      users: loaded.user as UserMetadata[],
      unparseable,
    };
  }

  /**
   * Verify the live metadata tree. With `repair: true`, deterministic
   * and recoverable repairs are applied (ownership rebuilds, dangling
   * deployment-link clearing, usage reconciliation, orphan-release
   * quarantine copies) and reported in `repaired`.
   */
  async verify(options: { repair?: boolean } = {}): Promise<MetadataIntegrityReport> {
    const started = Date.now();
    const records = await this.loadRecords();
    const { findings, repairs } = verifyMetadataRecords(records);
    const repaired: string[] = [];

    if (options.repair) {
      for (const repair of repairs) {
        const outcome = await this.#applyRepair(repair, records).catch(
          (error) => `failed: ${String(error)}`,
        );
        repaired.push(`${repair.type}:${subjectOf(repair)} -> ${outcome}`);
      }
      for (const project of records.projects) {
        const outcome = await this.#storage.quota
          .reconcileProjectUsage(project.id)
          .then((r) => (!r.consistent ? "usage-reconciled" : "usage-ok"))
          .catch((error) => `failed: ${String(error)}`);
        if (outcome === "usage-reconciled" || outcome.startsWith("failed")) {
          repaired.push(`reconcile-usage:${project.id} -> ${outcome}`);
        }
      }
    }

    const report: MetadataIntegrityReport = {
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      counts: {
        projects: records.projects.length,
        releases: records.releases.length,
        deployments: records.deployments.length,
        ownerships: records.ownerships.length,
        users: records.users.length,
        unparseable: records.unparseable.length,
      },
      findings,
      repaired,
      hasCritical: findings.some(
        (f) => f.kind === "critical" || f.kind === "irrecoverable",
      ),
    };
    this.#lastReport = report;
    return report;
  }

  async #applyRepair(
    repair: MetadataRepairAction,
    records: MetadataRecords,
  ): Promise<string> {
    const { repositories } = this.#storage;
    switch (repair.type) {
      case "rebuild-ownership": {
        const project = records.projects.find((p) => p.id === repair.projectId);
        if (!project) return "skipped:no-project";
        const now = new Date().toISOString();
        await repositories.ownership.create({
          schemaVersion: 1,
          projectId: project.id,
          ownerId: project.ownerId,
          collaborators: [],
          revision: 1,
          updatedAt: now,
        });
        return "ownership-rebuilt";
      }
      case "clear-release-deployment": {
        const release = records.releases.find((r) => r.id === repair.releaseId);
        if (!release) return "skipped:no-release";
        await repositories.releases.update(release.id, release.revision, (current) => ({
          ...current,
          deploymentId: null,
        }));
        return "deployment-link-cleared";
      }
      case "quarantine-release": {
        const source = this.#storage.projectDirectories.releaseDir(
          repair.projectId,
          repair.releaseId,
        );
        const quarantineDir = this.#storage.filesystem.resolveFromRoot("quarantine");
        const existing = (await this.#storage.filesystem.listNames(quarantineDir)).filter(
          (name) => name.startsWith(`${repair.releaseId}-`),
        );
        if (existing.length > 0) return "already-quarantined";
        if (!(await this.#storage.filesystem.exists(source))) {
          return "skipped:no-directory";
        }
        const suffix = `${Date.now().toString(36)}`;
        const destination = path.join(quarantineDir, `${repair.releaseId}-${suffix}`);
        await cp(source, destination, { recursive: true });
        return "copied-to-quarantine";
      }
      case "reconcile-usage":
        return "handled-by-usage-sweep";
    }
  }
}

function subjectOf(repair: MetadataRepairAction): string {
  switch (repair.type) {
    case "rebuild-ownership":
      return repair.projectId;
    case "clear-release-deployment":
      return repair.releaseId;
    case "quarantine-release":
      return repair.releaseId;
    case "reconcile-usage":
      return repair.projectId;
  }
}
