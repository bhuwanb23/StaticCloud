# Login

[← Prototype index](README.md)

- **URL:** `/admin/login`
- **Layout:** Auth split layout
- **Access:** signed-out only
- **Source:** `features/auth/LoginPage.tsx`

---

- **Heading:** "Welcome back" + subtext "Sign in to your StaticCloud console."
- **Lock badge:** LockKeyhole icon chip above the heading.
- **Form fields:** Username (placeholder `e.g. ops.alice`), Password with show/hide eye toggle.
- **Feedback:** inline field errors under fields; friendly top-level error banner (lockout messages surface here — repeated failures trigger a temporary account lockout with remaining window).
- **Primary action:** full-width "Sign in" button (loading spinner state while submitting).
- **States:** submitting (disabled + spinner), error banner, field errors.
