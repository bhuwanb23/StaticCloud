# Dialogs, overlays & feedback

[← Prototype index](README.md)

- **Source:** `components/ui/dialog.tsx`, `confirm-dialog.tsx`, `components/feedback/`

---

| Dialog                                       | Used on                    | Contents                                                                                                                             |
| -------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `ConfirmDialog` (generic)                    | Everywhere                 | Title, description, optional type-to-confirm text field, Cancel + confirm (danger variant for destructive)                           |
| `UserDialog`                                 | Users                      | Create/edit user form (see §7.3)                                                                                                     |
| `AddMemberDialog`                            | Members tab                | User select + role select                                                                                                            |
| `TransferOwnershipDialog`                    | Members tab                | Member select + warning copy                                                                                                         |
| `ManifestDialog`                             | Releases tab               | Searchable file manifest list                                                                                                        |
| Publish / Cancel / Force-publish confirms    | Deployments, detail page   | Action-specific copy (§4.4, §5.2)                                                                                                    |
| Revoke session / member / lifecycle confirms | Account, Members, Settings | Standard confirm pattern                                                                                                             |
| Delete-project confirm                       | Settings danger zone       | Type-to-confirm gate                                                                                                                 |
| **Toast system** (`ToastProvider`)           | Global                     | Bottom-corner stacked cards: success (CheckCircle2), error (AlertTriangle), info — icon, title, message, dismiss X; max stack capped |

---
