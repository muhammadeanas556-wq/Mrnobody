# Update: one client login → multiple projects (5 Dec 2026)

One client = one email + one password = any number of assigned projects. ("Projects" are the clients you create under **Add Client**, e.g. "Mr Nobody".)

## Files to replace (same paths)
| File | What changed |
|---|---|
| `index.html` | **Client Access** form: no single "Client" dropdown any more. A project checklist (search when you have more than 5 projects, Select all / Clear, "2 of 4 projects selected"); each project you turn on shows its own platform toggles. Edit a login later to add or remove projects without creating a new account. Logins list shows every project with its platforms. Client page lists all logins that include that project. **Client portal:** a "Your projects" switcher (swipeable on phones) shows only the assigned projects; each project shows only its enabled platforms. Mobile layout for the new parts. Older demo data is converted automatically. |
| `api/admin.js` | `createClientLogin` / `updateClientLogin` / `deleteClientLogin` now work with one login + a list of projects. Refuses a second login for the same email. If anything fails while creating, the new account is rolled back. |
| `README.md` | Setup step for the new SQL file, updated security notes. |

## New file
| File | Purpose |
|---|---|
| `supabase/003_multi_project_logins.sql` | Tables `client_logins` (one row per email) and `client_login_projects` (one row per assigned project + its platforms). Moves your existing client logins over automatically (same email and password, nobody is re-invited). Rewrites the client Row Level Security rules for all tables and Storage: a client can only read projects assigned to their active login, and only the platforms enabled for each project. |

Unchanged: `sw.js`, `vercel.json`, `package.json`, `api/_supa.js`, `api/config.js`, `api/manifest.js`, `api/icon.js`, `icons/`, `supabase/schema.sql`, `supabase/002_tasks_reports_storage.sql`.

## Deploy order
1. Supabase → SQL Editor → run `supabase/003_multi_project_logins.sql`.
2. Replace `index.html`, `api/admin.js`, `README.md`, add `supabase/003_multi_project_logins.sql` in GitHub → commit → Vercel deploys.
Do both close together: between step 1 and 2, existing clients can still sign in but the old page can't read the new tables.

## Tested here
- **Database (PostgreSQL 16 with Supabase stand-ins):** schema → 002 → old-style logins → 003 run twice. Old logins moved correctly. A login with 2 projects sees exactly those 2 projects and only their enabled platforms (activities, performance, tasks, Storage files); can't insert/update/delete anything or change its own assignments; deactivated login and anonymous visitors see nothing; admin sees all. Removing a platform from a project, deleting a project, or deleting the user updates logins automatically. The assignment function can't be called from the browser.
- **API:** 19 checks with a fake Supabase — one account per email, edit adds/removes projects on the same account, validation, rollback, admin-only.
- **App (headless Chrome, desktop 1280px + phone 390px, demo mode):** 39 checks, no JavaScript errors — create a 2-project login, per-project platforms, duplicate email refused, edit add/remove projects, preview, client sign-in sees only assigned projects, project switching, old demo data conversion.

## Not tested here
Your real Supabase project and Vercel deploy (not reachable from my workspace), and the cloud sign-in path in a browser. After deploying: create a login with 2 projects, sign in as that client on your phone, and check that both projects (and nothing else) appear.
