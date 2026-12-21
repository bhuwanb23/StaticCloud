import { buildApp } from "./app.js";
import { loadConfig, configSummary } from "./config.js";
import { ShutdownCoordinator } from "./reliability/shutdown.js";

let config;
try {
  config = loadConfig();
} catch (error) {
  // Fail before accepting traffic; never mark ready on invalid configuration.
  console.error(error instanceof Error ? error.message : "Invalid configuration");
  process.exit(1);
}

const app = await buildApp();

app.log.info({ config: configSummary(config) }, "StaticCloud API starting");

// Phase 11.10 graceful shutdown: readiness/mutation gates engage
// synchronously, in-flight work drains within the configured
// deadline, and the process force-exits past it (restart recovery
// reconciles anything unfinished).
const coordinator = new ShutdownCoordinator(app, {
  deadlineMs: config.shutdownDeadlineMs,
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void coordinator
      .shutdown(signal)
      .then((completed) => process.exit(completed ? 0 : 1))
      .catch(() => process.exit(1));
  });
}

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info({ host: config.host, port: config.port }, "StaticCloud API listening");
} catch (error) {
  app.lifecycle.ready = false;
  app.log.error(
    { err: error, module: "http", operation: "startup" },
    "Unable to start server",
  );
  await app.close().catch(() => undefined);
  process.exit(1);
}
