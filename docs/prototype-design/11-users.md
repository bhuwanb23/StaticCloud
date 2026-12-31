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
