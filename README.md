# StaticCloud

StaticCloud is a self-service platform for hosting multiple static websites from
one Azure App Service.

## Phase 1 foundation

The current foundation contains:

- `apps/api`: TypeScript and Fastify backend
- `apps/web`: React, Vite, React Router, and Tailwind management shell
- `packages/shared`: shared Zod schemas, types, and route constants

Azure deployment is intentionally deferred until the target App Service
environment-specific Phase 0 checks are complete.

## Local development

```powershell
npm install
npm run dev
```

The API listens on `http://127.0.0.1:3000` by default and the Vite dashboard
listens on `http://127.0.0.1:5173`. Vite proxies `/api` requests to the API.

## Validation

```powershell
npm run typecheck
npm test
npm run build
```

The API accepts `PORT`, `HOST`, `NODE_ENV`, `APP_VERSION`, and `WEB_DIST_DIR`
environment variables. In production, `WEB_DIST_DIR` should point to the
compiled web assets so the API can serve `/admin/*` navigation.
