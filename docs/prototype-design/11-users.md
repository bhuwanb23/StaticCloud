# Users (platform administration)

[← Prototype index](README.md)

- **URL:** `/admin/admin/users`
- **Layout:** App shell
- **Access:** platform permission `users.create`
- **Source:** `features/admin/UsersPage.tsx`

---

- **Header:** `<h1>` "Users" + **"New user"** primary button (Plus).
- **Users table:** avatar+name (+ "You" badge) w/ `CopyButton` for user id, username, email, platform role badge (`PLATFORM_ROLE_META`), status badge (`USER_STATUS_META`), Created, Last sign-in, **Actions** row dropdown (MoreHorizontal): Edit, Change role, Reset password, Disable/Enable (Ban/Check icons).
- **Create/Edit dialog** (`UserDialog`): Display name (required), Username (create only, hint `e.g. ops.alice`), Email (optional), Password (create; min-length), Platform role select. Footer Cancel/Create-Save.
- **Reset password:** reuses the password dialog pattern (`PasswordChangeForm` rules).
- **Disable user:** `ConfirmDialog` ("Disable this user?").
- **Pagination** footer. Skeleton rows + `ErrorState` states.

---

**Implementation notes (prototype alignment, Dec 2026):**

- Server-side search/filters: `GET /admin/users?search=&status=&platformRole=` (case-insensitive substring over username/display name/email); filters reset to page 1, search debounced 300 ms.
- Header carries the mono `users.create` permission chip (aria-hidden) + prototype subtitle; footer reads "Showing X–Y of Z users".
- Each row shows the copyable full user ID under the display name.
- Create dialog password starts empty: type one or click **Generate** (no silent pre-fill), then convey it to the new user.
- Profile edits (`PATCH /admin/users/:id`) are audit-recorded as `user.profile_updated`.
