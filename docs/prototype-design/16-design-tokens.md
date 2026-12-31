# Design tokens (current theme)

[← Prototype index](README.md)

- **Source:** `apps/web/src/styles/tokens.css`

---

Source: `apps/web/src/styles/tokens.css` — dark-first; light theme overrides the same variables. Components reference tokens only (no inline hex).

**Dark palette:** bg `#070a12` · surface `#0b0f1a` · surface-2 `#101525` · surface-3 `#171f36` · line `#1e2740` · ink `#e9edf7` · ink-muted `#9aa7c2` · ink-faint `#8694b3`
**Accent:** `#6366f1` (strong `#818cf8`, soft 16% alpha) · filled-button solids: accent `#5558e8`, danger `#dc2626`, success `#047857` (AA white-text contrast)
**Status:** success `#34d399` · warning `#fbbf24` · danger `#f87171` · info `#38bdf8` (each with 12% soft background)
**Brand gradient:** `linear-gradient(135deg, #6366f1, #8b5cf6 55%, #d946ef 130%)` — avatars, logo tile, user-menu avatar
**Sidebar gradient:** subtle top-down accent wash · **Ambient glow:** two radial gradients (accent 14%, magenta 8%) at page top
**Shadows:** card `0 1px 2px rgba(0,0,0,.4), 0 10px 28px -14px rgba(0,0,0,.55)` · pop (menus/dialogs) deeper · accent glow ring for primary buttons
**Shape language:** cards rounded-xl with 1px line border; controls rounded-md; badges fully rounded pills; uppercase micro-labels (11px, tracking-wide) for sidebar sections and stat labels.

**Light theme:** bg `#f3f5fa`, white surfaces, indigo accent `#4f46e5` — same token names.

---
