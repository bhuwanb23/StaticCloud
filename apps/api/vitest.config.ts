import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 30000,
    // Full-app builds (recovery + queue startup) can exceed the 10s
    // default hook timeout on loaded Windows machines.
    hookTimeout: 60000,
    // Cap parallel test files: on Windows, many concurrent test processes
    // hammering temp files intermittently fail atomic-write renames with
    // EPERM (known flake in storage seeding). Two workers keep CI fast
    // while avoiding rename storms on developer machines.
    maxWorkers: 2,
  },
});
