# Audit log

[← Prototype index](README.md)

- **URL:** `/admin/admin/audit`
- **Layout:** App shell
- **Access:** platform permission `audit.view`
- **Source:** `features/admin/AuditPage.tsx`

---

- **Header:** `<h1>` "Audit log" + subtext "Security-relevant events across the platform — newest first, append-only."
- **Filter bar:** action text filter ("Filter by action, e.g. user.disabled"), outcome select (Any outcome / Success / Failure), actor user ID field.
- **Table:** Time (absolute), Outcome badge (Success/Failure), **Actor** (short id + copy), **Action** (mono), **Target**, **Summary** text.
- **Pagination** footer. `EmptyState` when no events match.

---

**Implementation notes (prototype alignment, Dec 2026):**

- Column order matches the prototype: Time · Outcome · Actor · Action · Target · Summary; outcome badges read Success/Failure.
- Actor and target cells carry copy buttons (full IDs on hover via `title`).
- New audited actions feeding this log: `user.profile_updated`, `overload.admission_paused`, `overload.admission_resumed`.
