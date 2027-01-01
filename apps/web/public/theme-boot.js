// Applies the persisted (or OS-preferred) theme before first paint so
// there is no flash of the wrong theme. External file so the management
// CSP can keep `script-src 'self'` with no 'unsafe-inline'.
// Keep in sync with src/app/theme.tsx (initialTheme/applyTheme).
(function () {
  var theme = "light";
  try {
    var stored = window.localStorage.getItem("staticcloud-theme");
    if (stored === "dark" || stored === "light") {
      theme = stored;
    } else if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      theme = "dark";
    }
  } catch {
    // storage/matchMedia unavailable — fall through to light
  }
  document.documentElement.dataset.theme = theme;
  if (theme === "dark") {
    document.documentElement.classList.add("dark");
  }
})();
