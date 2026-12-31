# Account

[← Prototype index](README.md)

- **URL:** `/admin/account`
- **Layout:** App shell
- **Access:** signed-in
- **Source:** `features/account/AccountPage.tsx`

---

Stacked `Section` cards:

1. **Profile:** avatar (initials, brand gradient) · display name + username (`@…` mono) + platform role `Badge` · account status badge (`USER_STATUS_META`) · **Display name** field + **Email** field (prefilled `you@example.com` placeholder) → Save. `CopyButton` for user ID.
2. **Password:** the shared `PasswordChangeForm` (current/new/confirm with eye toggles).
3. **Active sessions** (`SessionsCard`): list of signed-in sessions — device icon (MonitorSmartphone), created/last-seen relative times, **"Current session"** badge on this one; per-session **Revoke** (LogOut icon) and **"Revoke all other sessions?"** bulk action — both behind confirm dialogs.

---
