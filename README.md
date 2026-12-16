# StaticCloud

StaticCloud is a self-service platform for hosting multiple static websites from
one Azure App Service.

## Phase 1 foundation

The current foundation contains:

- `apps/api`: TypeScript + Fastify modular monolith (config, Pino logging,
  standardized errors, health/readiness, admin-shell serving)
- `apps/web`: React, Vite, React Router, and Tailwind management shell with a
  centralized, contract-validated API client
- `packages/shared`: shared versioned success/error envelopes, stable error
  codes, Zod schemas/types, and route constants used by both sides

API responses use envelopes: `{ ok: true, data, requestId }` on success and
`{ ok: false, error: { code, message, requestId, details? } }` on failure.

Azure deployment is prepared (`docs/operations/azure-deployment.md`) but
intentionally **not executed** until the target App Service Phase 0 checks pass
and deployment is explicitly approved.

## Local development

```powershell
npm install
npm run dev
```

The API listens on `http://127.0.0.1:3000` by default and the Vite dashboard
listens on `http://127.0.0.1:5173`. Vite proxies `/api` requests to the API, so
the frontend uses the same relative paths as production. See `.env.example`
for non-secret configuration examples.

## Validation

```powershell
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
npm run smoke:production
```

`smoke:production` starts only the compiled Node.js server (no Vite) and
verifies `/admin`, direct `/admin/projects`, health endpoints, the JSON 404
envelope for unknown APIs, and that `/sites/*` is never intercepted by the SPA
fallback.

```powershell
npm run package:production
```

Stages a self-contained production artifact under `release/` for the gated
Azure deployment. Do not deploy it until Phase 0 validation and the runbook
gates in `docs/operations/azure-deployment.md` are satisfied.

## Configuration

Validated server-side variables include `NODE_ENV`, `PORT`, `HOST`,
`APP_VERSION`, `WEB_DIST_DIR`, `DATA_ROOT`, `LOG_LEVEL`, `PUBLIC_BASE_URL`,
`CORS_ORIGINS`, and `AUTH_MODE`. Invalid configuration fails startup before
traffic is accepted; production rejects development auth bypasses and wildcard
CORS. Secrets must never be placed in `VITE_*` variables (those are public).
