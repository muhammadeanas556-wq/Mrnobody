# Supabase integration update (5 Dec 2026)

## Files to replace (same paths as before)
| File | What changed |
|---|---|
| `index.html` | supabase-js 2.45.4 → 2.107.0 (works with `sb_publishable_` keys). Password reset ("Forgot your password?" + "Choose a new password"). Proof screenshots saved to Supabase Storage. Moving an activity to another client/platform moves its file too, and deleting an activity or client removes its files. Every exported PDF/Excel report is also saved to Storage + `reports` table. No other design or layout changes. |
| `api/_supa.js` | Reads `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (old names still work). New-format keys are sent only on the `apikey` header, as Supabase requires; the old code would have been rejected with "Invalid JWT". Refuses a secret key placed in the public variable. |
| `api/config.js` | Cloud mode needs only URL + publishable key. Adds `adminApi` flag. |
| `api/admin.js` | Clear message if `SUPABASE_SECRET_KEY` is missing. |
| `api/manifest.js`, `api/icon.js` | Read branding with the publishable key (no secret needed). |
| `.env.example` | Your project URL + publishable key; secret key placeholder. |
| `README.md` | Updated setup, verification and security notes. |

## New files
| File | Purpose |
|---|---|
| `supabase/002_tasks_reports_storage.sql` | Run after `schema.sql`. Adds the tables `social_accounts`, `tasks`, `reports`, `files`; `activity_proofs.storage_path`; extra indexes; 4 private Storage buckets + access rules. |
| `CHANGES.md` | This file. |

Unchanged: `sw.js`, `vercel.json`, `package.json`, `.gitignore`, `icons/`, `supabase/schema.sql`.

## Tested here
- **Database:** `schema.sql` + `002` on PostgreSQL 16 with stand-ins for Supabase's auth/storage schemas. Both ran twice, cleanly. 38 rule checks passed: admin full access; client sees only their own client and enabled platforms, and is read-only (cannot insert, update, delete or upload); 2nd client isolated; deactivated client sees nothing; anonymous visitors see only branding; storage folders per client and platform; overlap and validation checks; earlier days unchanged when a new day is added; cascades on delete.
- **API:** 15 checks with a fake Supabase gateway, covering your exact variable names, the `sb_secret_` header rule, admin-only access, and no secret ever returned to the browser.
- **App in headless Chrome:** 32 checks against a fake Supabase backend. Covered: admin login, create, edit and delete with a screenshot (Storage), refresh, logout → login, a 2nd browser as "another device", client portal isolation, the forgot-password email, the reset link → new password → login, the expired link, and the saved report copy. Demo mode was also regression-tested.

## Not tested here
My workspace could not reach `wzreyqbjlxpzmchxwafq.supabase.co`, so nothing was run against your real project or a real Vercel deploy. Use README step 4 ("Check the database connection") after deploying.
