import { buildApp } from "./app.js";
import { loadConfig, configSummary } from "./config.js";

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

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.lifecycle.ready = false;
  app.log.info({ signal, module: "http", operation: "shutdown" }, "Shutting down");
  await app.close();
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown(signal)
      .then(() => process.exit(0))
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
