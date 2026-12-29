# StaticCloud User Guide

Practical guides for people deploying and running sites on StaticCloud. Every command, code, and behavior below was verified against the current system (live probes, 2026-12-29). When something fails, start with the [Error Catalog](error-catalog.md) and search for the exact code you see.

## Which guide do I need?

| I want to…                                  | Read                                                     |
| ------------------------------------------- | -------------------------------------------------------- |
| Sign in, create my first project            | [Getting started](getting-started.md)                    |
| Deploy a site (dashboard or ZIP upload)     | [Deploying your site](deploying-your-site.md)            |
| Automate deploys with the CLI or API tokens | [CLI and API](cli-and-api.md)                            |
| Understand/fix an error message or code     | [Error catalog](error-catalog.md)                        |
| Operate the server (Azure, config, backups) | [Production guides](../prod/production-configuration.md) |

## The one concept that prevents most problems: serving mode

StaticCloud serves sites in one of two modes, configured by the operator:

- **Isolated mode (public sites):** each site gets its own subdomain, `https://<slug>.<base-domain>/`. Root-absolute links (`href="/"`, `src="/assets/app.js"`) work exactly as they do on any normal web host. **Use this for anything public.**
- **Path mode (trusted-internal only):** sites live under the dashboard's own domain at `/sites/<slug>/`. Root-absolute references resolve against the dashboard origin — not your site — so builds must use the `/sites/<slug>/` base path (see [Deploying your site](deploying-your-site.md)). Path mode must never host untrusted tenants.

Not sure which mode your instance uses? Look at a published site URL: `https://example.com/sites/my-site/` is path mode; `https://my-site.example.com/` is isolated mode.

## Related operator docs

- [Admin guide](../prod/admin-guide.md) — day-to-day administration
- [Developer guide](../prod/developer-guide.md) — API and integration reference
- [Framework hosting](../prod/framework-hosting.md) — per-framework notes
- [Initial deployment](../prod/initial-deployment.md) — first production bring-up
- [Runbooks](../reliability/runbooks.md) — incident response
