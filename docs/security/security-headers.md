# Security Headers (§10.7)

Applied by an `onSend` hook (`apps/api/src/security/headers.ts`) keyed by
surface: isolated content origins / path-mode `/sites/*` are **hosted**;
everything else (management host, API, dashboard, static, unknown-host
404s) is **management**. Handler-set values are never overwritten.

## Management profile (strict)

```text
Content-Security-Policy: default-src 'self'; script-src 'self';
  style-src 'self' https://fonts.googleapis.com;
  font-src https://fonts.gstatic.com; img-src 'self' data:;
  connect-src 'self'; object-src 'none'; base-uri 'self';
  frame-ancestors 'none'; form-action 'self'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
Strict-Transport-Security: max-age=31536000; includeSubDomains  (production only)
```

The dashboard's pre-paint theme script lives in `/theme-boot.js`
(external, `apps/web/public/theme-boot.js`) so `script-src 'self'`
holds with no `'unsafe-inline'`.

## Hosted profile (balanced, locked decision)

Tenant sites are arbitrary static builds (inline scripts/styles are
common), so the default hosted CSP permits them while banning plugin
content and limiting framing:

```text
Content-Security-Policy: default-src 'self' data: blob:;
  script-src 'self' 'unsafe-inline' 'unsafe-eval';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:;
  font-src 'self' data: https:; connect-src 'self' https: wss:;
  media-src 'self' data: blob: https:; worker-src 'self' blob:;
  object-src 'none'; base-uri 'self'; frame-ancestors 'self' https:
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

No `X-Frame-Options` on hosted responses (CSP `frame-ancestors`
governs); no HSTS (host-scoped; the management host policy suffices
and tenant subdomains must not inherit a one-year pin from us).

## HOSTED_CSP override

`HOSTED_CSP` env var replaces the hosted default when it passes
startup validation: ≤2048 chars, directive allowlist
(`default/script/style/img/font/connect/media/worker/object-src`,
`base-uri`, `frame-ancestors`, `form-action`, `manifest-src`), and no
bare `*`, `filesystem:` or `javascript:` in `script-src` /
`object-src` / `default-src`. Invalid values fail startup closed.
