import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const CONTENT_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
]);

function isWithin(parent, candidate) {
  const relativePath = path.relative(parent, candidate);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

function respond(res, status, message, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    ...extraHeaders,
  });
  res.end(message);
}

async function handleRequest(req, res, sitesDir) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    respond(res, 405, "Method Not Allowed", { allow: "GET, HEAD" });
    return;
  }

  let pathname;
  try {
    const rawPath = (req.url ?? "/").split("?", 1)[0];
    pathname = decodeURIComponent(rawPath);
  } catch {
    respond(res, 400, "Bad Request");
    return;
  }

  if (pathname.includes("\0")) {
    respond(res, 400, "Bad Request");
    return;
  }

  const route = /^\/sites\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  if (!route || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(route[1])) {
    respond(res, 404, "Not Found");
    return;
  }

  try {
    const realSitesDir = await realpath(sitesDir);
    const projectPath = path.resolve(realSitesDir, route[1]);
    if (!isWithin(realSitesDir, projectPath)) {
      respond(res, 404, "Not Found");
      return;
    }

    const realProjectDir = await realpath(projectPath);
    if (!isWithin(realSitesDir, realProjectDir)) {
      respond(res, 404, "Not Found");
      return;
    }

    const relativeFile = route[2] || "index.html";
    let resolvedFile = path.resolve(realProjectDir, relativeFile);
    if (!isWithin(realProjectDir, resolvedFile)) {
      respond(res, 404, "Not Found");
      return;
    }

    resolvedFile = await realpath(resolvedFile);
    if (!isWithin(realProjectDir, resolvedFile)) {
      respond(res, 404, "Not Found");
      return;
    }

    const fileInfo = await stat(resolvedFile);
    if (!fileInfo.isFile()) {
      respond(res, 404, "Not Found");
      return;
    }

    const contentType =
      CONTENT_TYPES.get(path.extname(resolvedFile).toLowerCase()) ??
      "application/octet-stream";
    res.writeHead(200, {
      "content-length": fileInfo.size,
      "content-type": contentType,
    });

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    await pipeline(createReadStream(resolvedFile), res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }

    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      respond(res, 404, "Not Found");
      return;
    }

    respond(res, 500, "Internal Server Error");
  }
}

export function createHostingServer({ sitesDir }) {
  if (!sitesDir) {
    throw new TypeError("sitesDir is required");
  }

  const resolvedSitesDir = path.resolve(sitesDir);
  return http.createServer((req, res) => {
    void handleRequest(req, res, resolvedSitesDir);
  });
}
