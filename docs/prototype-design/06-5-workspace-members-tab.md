# Workspace tab — Members

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId?tab=members`
- **Parent page:** [Project workspace](06-project-workspace.md)
- **Source:** `features/workspace/MembersTab.tsx`

---

- **Members table:** avatar-initials + display name (+ "You" badge), role badge (Owner Crown / Developer / Viewer), status (Active/Revoked badges), Added (relative time), **Actions** (row dropdown: change role, remove).
- **Add member** button → **`AddMemberDialog`**: user select (from platform users), role select with descriptions ("Developer — deploy & configure", "Viewer — read-only").
- **Transfer ownership** → **`TransferOwnershipDialog`**: member select + warning copy + confirm.
- **Remove member** → `ConfirmDialog` ("Revoke this member's access?").
- Permission note banner for non-owners: "You can view members, but only the project owner can change access."
- Owner row is crowned and cannot be removed via the list.
