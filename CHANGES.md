# Fix: "Only the admin can do this." when creating a client login (6 Dec 2026)

## Files to replace
| File | What changed |
|---|---|
| `api/admin.js` | The admin check now reads your profile with your own sign-in. Before, it used `SUPABASE_SECRET_KEY`, and a wrong key showed up as "Only the admin can do this.". Now the secret key is tested separately and its real problem is shown, with the fix: it was rejected by Supabase (wrong key or a different project), it is the publishable key, or it can't see your profile. |
| `api/_supa.js` | New `userRest()` helper. The publishable key (or a legacy anon key) put into `SUPABASE_SECRET_KEY` is detected. |

No database change. `index.html` is unchanged.

## Tested here
Stand-in Supabase server. With the old code, a publishable key, a key from another project, or a legacy anon key in `SUPABASE_SECRET_KEY` all gave "Only the admin can do this.". With the new code, each one shows its own message. A correct key creates the login, and a client account still gets "Only the admin can do this.".

---

# Fix: slow reload + "Could not find the table 'public.client_logins'" (5 Dec 2026, later)

## Files to replace
| File | What changed |
|---|---|
| `index.html` | A loading screen appears instantly and says which step is running. Fonts and icon styles no longer block the page. The Supabase library gets 15 s per CDN and falls back to a second CDN (unpkg). Database pages load in parallel. If startup takes longer than 30 s you get a message instead of a blank page. If the CDNs are down you get "Try again" instead of a silent demo mode. If the 003 database step hasn't been run, the admin can still sign in and sees a banner explaining it. Clients see "being updated", and the "access deactivated" message now actually stays on screen. |
| `sw.js` | CDN libraries and fonts are kept on the device after the first download, so reloads don't fetch them again. If the network hasn't answered in 5 s, the saved app page is shown. |
| `supabase/003_multi_project_logins.sql` | Ends with `notify pgrst, 'reload schema';` so the new tables are visible to the website right away. |

`api/admin.js` and `README.md` are unchanged since the multi-project update.

## Tested here
- **Slow CDN** (fonts, icons, libraries answering after 20 s): before the fix the screen stayed blank for 20.3 s; after it the loading screen shows at 0.1 s and the login at 0.3 s.
- **Cloud startup** (stand-in Supabase library, 150 ms per request, 2,500 records): reload shows the portal in 1.4 s. With jsDelivr hanging, the backup CDN is used. With both CDNs down, an error with Try again is shown.
- **003 not run:** the admin signs in and sees the banner. A client sees a friendly message.
- Earlier suites re-run: 39 UI checks pass; 003 re-runs cleanly on PostgreSQL.

---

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


## 004 — multi-platform activities and combined monthly reports
- Daily activity rows now carry `platform_ids` while retaining `platform` as a legacy primary-platform field. Existing rows are backfilled.
- Activity entry supports selecting multiple enabled client platforms in one saved activity. Combined totals count the activity once; platform breakdowns attribute it to each selected platform.
- Client RLS permits an activity when at least one selected platform is assigned to that login. Combined archived reports (`platform IS NULL`) are scoped to the owning client login.
- Run `supabase/004_multi_platform_activities_combined_reports.sql` after migrations 001–003.

## Implementation checks for update 004
- Extracted inline application JavaScript from both shipped HTML entry points and passed `node --check`.
- Confirmed the root `index.html` and `/api/index.html` copies are identical.
- The real Supabase database, authenticated client RLS behaviour, signed Storage URLs, PDF rendering in a browser, and production deployment were not available to execute here. Run migration 004 and follow the post-deploy checklist before relying on the live workflow.
