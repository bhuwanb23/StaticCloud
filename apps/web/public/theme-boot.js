// Apply the persisted theme before first paint (dark-first default).
// External file (Phase 10.7) so the management CSP can keep
// `script-src 'self'` with no 'unsafe-inline'.
try {
  var stored = localStorage.getItem("sc-theme");
  document.documentElement.dataset.theme = stored === "light" ? "light" : "dark";
} catch {
  document.documentElement.dataset.theme = "dark";
}
