# MA Social CRM

A social media management CRM. The admin records daily work for each client and platform. Weekly, monthly and yearly reports are calculated automatically, and clients get a read-only portal that shows only the platforms they're allowed to see.

- **Front end:** `index.html` (one file, no build step) + `sw.js` (installable app / PWA)
- **Server:** Vercel serverless functions in `/api` (no npm packages needed)
- **Database + login:** Supabase (PostgreSQL + Supabase Auth + Row Level Security)

If the database isn't connected yet, the site runs in **demo mode** (`admin` / `admin123`). In demo mode the data stays only in that browser.

---

## Setup (about 15 minutes, all free tiers)

### 1. Supabase (database)
1. Go to https://supabase.com → **New project**. Choose a name, a strong database password and the region nearest to you (e.g. Mumbai / Singapore).
2. Open **SQL Editor → New query**. Paste everything from `supabase/schema.sql` and click **Run**.
3. Open **Authentication → Users → Add user → Create new user**. Enter *your* admin email and password, and tick **Auto Confirm User**.
4. Back in **SQL Editor**, run this with your own email and name:
   ```sql
   select public.make_admin('you@example.com', 'Muhammad Anas');
   ```
5. Open **Project Settings → API** (or **API Keys**) and copy three values:
   - Project URL → `SUPABASE_URL`
   - `anon` / publishable key → `SUPABASE_ANON_KEY`
   - `service_role` / secret key → `SUPABASE_SERVICE_ROLE_KEY` ⚠️ secret

### 2. GitHub
1. Create a new **private** repository (e.g. `ma-social-crm`).
2. Upload **all files and folders from this ZIP**, keeping the folders (`api/`, `icons/`, `supabase/`). Commit.
   - Never upload a `.env` file containing your keys.

### 3. Vercel
1. In https://vercel.com, click **Add New → Project** and import the GitHub repository.
2. Framework Preset: **Other**. Leave the build command and output directory empty.
3. Open **Environment Variables** and add the three keys from step 1.5:
   `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
4. Click **Deploy**. Open the site and sign in with the admin email and password from step 1.3.

> If you add or change environment variables later, run **Deployments → … → Redeploy**.

### 4. Optional: Supabase security settings
- **Authentication → Providers → Email:** turn **off** "Allow new users to sign up". Only you (the admin) create client logins from inside the CRM.
- **Authentication → URL Configuration:** set the Site URL to your Vercel address.

---

## Day-to-day use
| Task | Where |
|---|---|
| Add / edit / delete a client, with logo and platforms | Sidebar → **Add Client** |
| Create a client login; change a client's **email & password**; choose visible platforms; activate/deactivate | Sidebar → **Client Access** → *Email & password* |
| Change **your own** admin email & password | Profile (top right) → **Change email & password** |
| Record daily work | **Add Daily Activity** (on phones, the blue button) |
| Reach, views, followers, etc. | Dashboard → **Performance** tab, or inside a client/platform |
| PDF / Excel reports | Dashboard → **Reports** tab. Clients download their own reports from their portal. |
| CRM logo, name and app icon | Profile → **Change CRM logo** / **Change CRM app icon** |

After you create or change a client login, a **Login details** box shows the website, email and password so you can copy and send them to the client.

## Install as an app
- **iPhone:** Safari → Share → **Add to Home Screen**
- **Android:** Chrome → ⋮ → **Install app**
- **Desktop:** Chrome or Edge → install icon in the address bar

When you change the app icon, the version number goes up (`/api/icon?v=N`, `/api/manifest?v=N`, cache `macrm-shell-vN`), so browsers don't keep the old icon.
- **iPhone:** remove the app from the Home Screen and add it again; iOS saves the icon only once.
- **Android and desktop:** the icon updates on a later launch (usually within a day).

## Security summary
- Passwords are stored by Supabase Auth (hashed). The CRM never stores them itself.
- The `service_role` key exists only in Vercel environment variables. Only `/api/admin` uses it, and only after checking that the caller is the admin.
- Row Level Security in the database:
  - **Admin:** full access.
  - **Client:** read-only access to their own client record, and only to the platforms you enabled.
  - **Deactivated client:** sees nothing and is also blocked from signing in.
  - **Audit log:** can be added to and read, never edited or deleted.
- Overlapping performance periods for the same client and platform are refused by the database, so nothing is counted twice.

## Files
```
index.html              the whole app (UI + logic)
sw.js                   service worker (offline shell, versioned cache)
vercel.json             headers / caching
package.json            Node version for the API functions (no dependencies)
api/config.js           gives the browser the public Supabase URL + anon key
api/admin.js            admin-only: create / change / delete client logins, change admin email
api/manifest.js         web app manifest with the current name + icon version
api/icon.js             current app icon (PNG)
api/_supa.js            shared helpers (not an endpoint)
icons/                  default icons (used until you upload your own)
supabase/schema.sql     tables, security rules, make_admin()
```

## Notes and limits
- **Images:** logos, profile pictures and proof screenshots are resized in the browser and stored in the database. This is fine for normal use. With very large numbers of screenshots, moving them to Supabase Storage would be the next step.
- **Data loading:** the app loads all records after login and calculates in the browser. That's fast for thousands of records; much larger volumes would need server-side summaries later.
- **CDN libraries:** PDF (jsPDF), Excel (SheetJS), charts (Chart.js), platform logos (Font Awesome) and the Supabase client load from cdnjs / jsDelivr.
