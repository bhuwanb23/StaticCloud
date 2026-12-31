# Project list

[← Prototype index](README.md)

- **URL:** `/admin/projects` (`?search=&status=&sort=` in query string)
- **Layout:** App shell
- **Access:** signed-in
- **Source:** `features/projects/ProjectListPage.tsx`

---

- **Header:** `<h1>` "Projects" + **"New project"** primary button (top-right).
- **Toolbar row:** search input ("Search by name, slug or description…"), **status filter** select (all statuses + each lifecycle state), **sort** select, **view-mode toggle**: Table view / Grid view (icon buttons).
- **Table view** (default): columns — project (gradient avatar w/ initials + name + slug), **status badge**, framework, updated (relative time), **Live** URL cell (`LiveUrlActions`: open-in-new-tab + copy buttons), chevron/link to workspace. Rows are links.
- **Grid view:** cards per project (avatar, name, status badge, description, framework, updated, live actions).
- **Pagination** footer (page size fixed, prev/next + page numbers).
- **URL-driven:** `?search=`, `?status=`, sort and page live in the query string (shareable, and the global sidebar search lands here).
- **States:** skeleton rows while loading · `EmptyState` "No projects yet" (first run, with create CTA) · "No projects match" (filtered, SearchX icon) · `ErrorState` with retry.
