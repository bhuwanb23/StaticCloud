// Light-only theme (prototype design): always light, applied before first
// paint. External file so the management CSP can keep `script-src 'self'`
// with no 'unsafe-inline'.
document.documentElement.dataset.theme = "light";
