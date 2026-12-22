import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

export default async function globalTeardown(): Promise<void> {
  const child = (globalThis as any).__e2eServerChild as
    { pid?: number; kill(signal?: string): boolean } | undefined;
  let pid = child?.pid;
  let dataRoot = "";
  try {
    const raw = await readFile(join(rootDir, "e2e", ".state", "seed.json"), "utf8");
    const seed = JSON.parse(raw) as { pid?: number; dataRoot?: string };
    pid = pid ?? seed.pid;
    dataRoot = seed.dataRoot ?? "";
  } catch {
    // No seed file: nothing recorded to clean up.
  }

  if (child) {
    try {
      child.kill("SIGTERM");
    } catch {
      // already gone
    }
  } else if (pid && pid > 0 && process.platform === "win32") {
    await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"]).catch(
      () => undefined,
    );
  }
  // Give the OS a moment to release file handles before deleting the tree.
  await new Promise((done) => setTimeout(done, 800));

  if (dataRoot) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await rm(dataRoot, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((done) => setTimeout(done, 500));
      }
    }
  }
}
