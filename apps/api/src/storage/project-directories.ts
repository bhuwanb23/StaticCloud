import { projectIdSchema, type ProjectId } from "@staticcloud/shared";
import { StorageFilesystem } from "./filesystem.js";
import { invalidPathError, storageConflict, storageNotFound } from "./errors.js";
import { randomBytes } from "node:crypto";

export type ProjectStorageRef = {
  projectId: string;
  projectDir: string;
  releasesDir: string;
};

export type OrphanReport = {
  /** Directory names under projects/ with no metadata record. */
  directoriesWithoutRecord: string[];
  /** Record IDs with no directory. */
  recordsWithoutDirectory: string[];
  /** Non-directory entries directly under projects/. */
  unexpectedEntries: string[];
  /** Release directory names not in the known set, keyed by project ID. */
  unknownReleasesByProject: Record<string, string[]>;
};

function parseProjectId(projectId: string): ProjectId {
  const parsed = projectIdSchema.safeParse(projectId);
  if (!parsed.success) {
    throw invalidPathError("Invalid project identifier");
  }
  return parsed.data;
}

/**
 * Owns the physical layout of project storage. All paths derive from the
 * immutable internal project ID — never from a slug or display name — so
 * renames never move directories. Nothing here deletes automatically:
 * suspicious data is reported or quarantined for admin review.
 */
export class ProjectDirectoryManager {
  constructor(private readonly fs: StorageFilesystem) {}

  projectDir(projectId: string): string {
    return this.fs.resolve("projects", parseProjectId(projectId));
  }

  releasesDir(projectId: string): string {
    return this.fs.resolve("projects", parseProjectId(projectId), "releases");
  }

  releaseDir(projectId: string, releaseId: string): string {
    if (!/^rel_[A-Za-z0-9_-]+$/.test(releaseId)) {
      throw invalidPathError("Invalid release identifier");
    }
    return this.fs.resolve("projects", parseProjectId(projectId), "releases", releaseId);
  }

  async createProjectStorage(projectId: string): Promise<ProjectStorageRef> {
    const id = parseProjectId(projectId);
    const projectDir = this.projectDir(id);
    if (await this.fs.exists(projectDir)) {
      throw storageConflict(`Project storage already exists: ${id}`);
    }
    const releasesDir = this.releasesDir(id);
    await this.fs.mkdirAll(releasesDir);
    return { projectId: id, projectDir, releasesDir };
  }

  async projectExists(projectId: string): Promise<boolean> {
    return this.fs.exists(this.projectDir(projectId));
  }

  /**
   * Compare on-disk directories with known metadata. Detection only —
   * unknown data is reported, never deleted or moved automatically.
   */
  async detectOrphans(input: {
    projectIds: readonly string[];
    releaseIdsByProject?: Readonly<Record<string, readonly string[]>>;
  }): Promise<OrphanReport> {
    const projectsDir = this.fs.resolve("projects");
    const entries = (await this.fs.exists(projectsDir))
      ? await this.fs.listEntries(projectsDir)
      : [];

    const directoryNames = entries.filter((e) => e.isDirectory).map((e) => e.name);
    const known = new Set(input.projectIds);

    const unknownReleasesByProject: Record<string, string[]> = {};
    for (const [projectId, releaseIds] of Object.entries(
      input.releaseIdsByProject ?? {},
    )) {
      const dir = this.releasesDir(projectId);
      if (!(await this.fs.exists(dir))) continue;
      const knownReleases = new Set(releaseIds);
      const releaseEntries = await this.fs.listEntries(dir);
      const unknown = releaseEntries
        .filter((e) => e.isDirectory && !knownReleases.has(e.name))
        .map((e) => e.name);
      if (unknown.length > 0) unknownReleasesByProject[projectId] = unknown;
    }

    return {
      directoriesWithoutRecord: directoryNames.filter((name) => !known.has(name)).sort(),
      recordsWithoutDirectory: [...known]
        .filter((id) => !directoryNames.includes(id))
        .sort(),
      unexpectedEntries: entries
        .filter((e) => !e.isDirectory)
        .map((e) => e.name)
        .sort(),
      unknownReleasesByProject,
    };
  }

  /** Move a project directory to quarantine for admin-reviewed cleanup. Never deletes. */
  async quarantineProject(projectId: string, reason?: string): Promise<string> {
    const id = parseProjectId(projectId);
    const source = this.projectDir(id);
    if (!(await this.fs.exists(source))) {
      throw storageNotFound(`Project storage not found: ${id}`);
    }
    void reason;
    const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
    const destination = this.fs.resolve("quarantine", `${id}-${suffix}`);
    await this.fs.move(source, destination);
    return destination;
  }
}
