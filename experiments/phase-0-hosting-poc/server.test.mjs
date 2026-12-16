import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createHostingServer } from "./server.mjs";

let rootDir;
let sitesDir;
let server;
let baseUrl;

test.beforeEach(async () => {
  rootDir = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-poc-"));
  sitesDir = path.join(rootDir, "sites");
  await mkdir(path.join(sitesDir, "alpha"), { recursive: true });
  await mkdir(path.join(sitesDir, "beta"), { recursive: true });
  await writeFile(path.join(sitesDir, "alpha", "index.html"), "alpha site");
  await writeFile(path.join(sitesDir, "beta", "index.html"), "beta site");

  server = createHostingServer({ sitesDir });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterEach(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
  await rm(rootDir, { recursive: true, force: true });
});

test("serves independent sites through the same dynamic route", async () => {
  const [alpha, beta] = await Promise.all([
    fetch(`${baseUrl}/sites/alpha/`),
    fetch(`${baseUrl}/sites/beta/`),
  ]);

  assert.equal(alpha.status, 200);
  assert.equal(await alpha.text(), "alpha site");
  assert.equal(beta.status, 200);
  assert.equal(await beta.text(), "beta site");
});

test("serves a newly added site without restarting the server", async () => {
  assert.equal(server.listening, true);
  await mkdir(path.join(sitesDir, "gamma"));
  await writeFile(path.join(sitesDir, "gamma", "index.html"), "gamma site");

  const response = await fetch(`${baseUrl}/sites/gamma/`);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "gamma site");
  assert.equal(server.listening, true);
});

test("does not serve paths outside the requested site's directory", async () => {
  const secretPath = path.join(rootDir, "staticcloud-poc-secret.txt");
  await writeFile(secretPath, "must remain private");

  try {
    const port = server.address().port;
    const response = await new Promise((resolve, reject) => {
      http
        .get(
          {
            hostname: "127.0.0.1",
            path: "/sites/alpha/%2e%2e/%2e%2e/staticcloud-poc-secret.txt",
            port,
          },
          resolve,
        )
        .on("error", reject);
    });
    assert.notEqual(response.status, 200);
    const body = await new Promise((resolve, reject) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(Buffer.concat(chunks).toString()));
      response.on("error", reject);
    });
    assert.notEqual(body, "must remain private");
  } finally {
    await rm(secretPath, { force: true });
  }
});
