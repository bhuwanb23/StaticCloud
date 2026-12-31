# Change password

[← Prototype index](README.md)

- **URL:** `/admin/change-password`
- **Layout:** Auth split layout
- **Access:** signed-in, password rotation due
- **Source:** `features/auth/ChangePasswordPage.tsx` + shared `PasswordChangeForm`

---

- Same form component reused on Account page (§7). Fields: **Current password**, **New password** (min-length hint), **Confirm new password** — each with show/hide eye toggle.
- **Primary action:** "Change password". On success: toast + redirect into the console.
- Used both for forced first-login rotation and voluntary changes.

---
