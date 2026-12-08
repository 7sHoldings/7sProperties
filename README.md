# Rental Property Manager

A clean rental property management app for tracking properties, tenants, leases, payments, expenses, and maintenance. Built with **Next.js 15 + Supabase + Tailwind**.

## Phase 1 features (in this MVP)

- Auth (email/password) via Supabase
- Properties — list, add (with default unit auto-created)
- Tenants — list, add, auto-create lease, auto-mark unit occupied
- Payments — bulk monthly view, per-tenant collection status, record payment
- Expenses — categorized log, per-property
- Maintenance — request log with priority, status, cost
- Reports — YTD income, expenses, net profit, per-property P&L, category breakdown
- Dashboard — KPIs and recent activity
- Row-level security (each user sees only their own data)

## Setup (~10 minutes)

### 1. Set up Supabase
1. Go to your existing Supabase project
2. Open **SQL Editor** → New query
3. Paste the entire contents of `supabase/schema.sql` and click **Run**
4. Go to **Storage** → New bucket → name it `documents`, set as **Private**
5. Open **SQL Editor** → New query → paste `supabase/storage-policies.sql` and **Run** (enables per-user file isolation)
6. **Auth → URL Configuration** — set the Site URL to your deployed domain (or `http://localhost:3000` for local) and add `<your-domain>/auth/callback` to redirect URLs
7. Go to **Project Settings → API** and copy:
   - Project URL
   - `anon` public key

### 2. Configure environment
```bash
cp .env.example .env.local
```
Edit `.env.local` and paste in your Supabase URL and anon key.

### 3. Install and run
```bash
npm install
npm run dev
```
Open http://localhost:3000 — it'll redirect you to login. Sign up with your email, confirm via the email Supabase sends, then start adding properties.

### 4. Deploy to Vercel
```bash
git add . && git commit -m "Initial rental management app"
git push origin main
```
On Vercel:
1. Import your repo
2. Add the same two env vars (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`)
3. Deploy — done.

### 5. Stripe ACH + card payments (optional)
Enable the tenant portal "Pay rent" flow.

1. Create a Stripe account (use test mode first).
2. In the Stripe Dashboard:
   - **Developers → API keys** — copy the publishable + secret keys
   - **Settings → Payment methods** — turn on **ACH Direct Debit** and **Financial Connections**
3. Set up the webhook endpoint:
   - **Developers → Webhooks → Add endpoint**
   - URL: `https://your-domain.com/api/stripe/webhook`
   - Events: `payment_intent.succeeded`, `payment_intent.processing`, `payment_intent.payment_failed`, `payment_intent.canceled`, `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`, `setup_intent.succeeded`
   - Copy the signing secret (starts with `whsec_`)
4. Add these env vars (both locally and on Vercel):
   - `STRIPE_SECRET_KEY`
   - `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
   - `STRIPE_WEBHOOK_SECRET`
   - `SUPABASE_SERVICE_ROLE_KEY` (used by the webhook handler only)
5. Run `supabase/v9-stripe-payments.sql` in the Supabase SQL Editor to add Stripe columns to `tenants`, `leases`, and `payments` plus the `tenant_payment_methods` table.
6. For local development run `stripe listen --forward-to localhost:3000/api/stripe/webhook` and use the printed `whsec_` value for `STRIPE_WEBHOOK_SECRET`.

ACH payments take 3–5 business days to clear. Until they do, the payment shows as **Processing** in both the tenant and landlord views. Cards clear instantly.

## Project structure

```
app/
  (app)/                    # Authenticated routes (sidebar layout)
    page.tsx                # Dashboard
    properties/             # List + new
    tenants/                # List + new (auto-creates lease)
    payments/               # Bulk collection + new
    expenses/               # List + new
    maintenance/            # List + new
    reports/                # P&L and category breakdowns
    layout.tsx              # Sidebar wrapper
  login/page.tsx            # Sign in / sign up
  layout.tsx                # Root
components/Sidebar.tsx
lib/supabase/
  client.ts                 # Browser client
  server.ts                 # Server client
middleware.ts               # Auth gate
supabase/schema.sql         # Database schema (run once)
```

## Phase 2 (in progress — most items now shipped)

- ✅ Property detail page with lease history, payments, expenses, maintenance
- ✅ Tenant detail page with lease & payment history
- ✅ Document upload (Supabase Storage with per-user isolation)
- ✅ Edit/delete on properties, tenants, payments, expenses, maintenance
- ✅ Edit an existing lease (rent, dates, deposit, due day) — from the tenant
  page, the property page, or by clicking the rent figure on Rent collection.
  Changing the rent applies to the whole lease, past months included; for a
  rent change that starts on a date, use **Renew lease** instead.
- ✅ Lease expiration alerts (90/60/30 day banner on dashboard)
- ✅ Password reset + email confirmation callback
- ⏳ Receipt photo upload from mobile (use upload UI on expense detail)
- ⏳ Multi-unit add UI (schema already supports it)

## Phase 3 (mobile + automation)

- React Native (Expo) app sharing the same Supabase backend — no backend rewrite needed
- Quick actions: record payment, log expense, snap receipt
- Email reminders to tenants for late rent (Supabase Edge Function + Resend)
- Tenant portal (separate auth role)

## Payments: rent vs. security deposit

Every payment is tagged as **Rent**, **Prorated rent**, or **Security deposit**
on the record-payment form (`/payments/new`, or "Record deposit" from the
command palette).

- **Prorated** is a part month — a mid-month move-in or move-out. Pick the
  days it covers (prefilled from the lease's start or end date) and the amount
  is worked out for you: `monthly rent ÷ days in that month × days covered`,
  with both ends counted. A whole month always comes to the exact monthly rent
  rather than a rounded daily rate.
- The figure is stored on the payment as `prorated_rent`, so that month is
  measured against the short rent instead of a full month — Rent collection
  and the tenant ledger both show the prorated amount as the rent due, and the
  ledger no longer carries a phantom balance. Paying less than the prorated
  figure still shows as a shortfall.
- Prorated counts as rent income like any other rent; only deposits are
  excluded. Rent collection shows a blue *Prorated* badge rather than an amber
  *Partial*.

- A deposit is money held for the tenant, not income, so deposit rows are left
  out of rent collection status, the P&L, and the cashflow charts. They still
  show in payment history, the CSV export, and the tenant's lifetime total.
- Recording a deposit feeds the **Security deposit** ledger on the tenant page,
  where deductions and refunds are tracked against it.
- `supabase/v13-payment-type.sql` adds the `payment_type` column; it is applied
  automatically (see **Database migrations** below). Payments recorded before it
  are backfilled as rent.

Until that migration is run the app still shows your complete payment history —
every payment is simply treated as rent, and the Payments page shows a banner
pointing at the migration. Recording rent keeps working; recording a *deposit*
asks you to run the migration first rather than saving it as rent.

## Database migrations (automated)

Schema changes ship with the code — no pasting SQL into the dashboard.

**One-time setup:** in Supabase go to **Project Settings → Database → Connection
string → URI**, copy the **Session pooler** URI (the direct host is IPv6-only and
GitHub's runners can't reach it), and add it to GitHub under
**Settings → Secrets and variables → Actions** as `SUPABASE_DB_URL`.

After that, every push to `main` that touches `supabase/**` runs
`.github/workflows/migrate.yml`, which applies whatever is outstanding. You can
also trigger it by hand from the **Actions** tab (with a "list only" option), or
run it locally:

```bash
export SUPABASE_DB_URL="postgresql://..."
npm run migrate:check   # list what would run, change nothing
npm run migrate         # apply
```

**How it works**

- `supabase/migrations.json` lists every SQL file in dependency order. Add each
  new migration to the **end** of that list.
- Applied files are recorded in `public.schema_migrations`, so runs are
  idempotent — re-running applies nothing.
- On first run against a database that already has your tables, the 18 files you
  ran by hand are recorded as applied **without being re-executed**; only new
  ones run. On an empty database the whole schema is built from scratch.
- Each migration runs in its own transaction and rolls back completely if it
  fails, so the schema is never left half-applied.
- Migrations must be **additive**. The runner refuses to apply any file
  containing `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, or `DELETE FROM` unless you
  explicitly set `ALLOW_DESTRUCTIVE=1`.

A brand-new Supabase project still needs the private `documents` storage bucket
created by hand (Storage → New bucket) — that isn't a SQL migration.

## Importing build costs (CSV, Excel or PDF)

On a construction project (Construction → a build → **Import build costs**) you
can upload an accounting export or a supplier invoice and have its costs read
into the project's expenses.

**CSV or Excel is the accurate path.** An export (QuickBooks and similar)
already carries its own Date, Category and Tag columns, so nothing is guessed:

- Columns are found by header name, below any report preamble rows.
- Your **Category** is used verbatim — no keyword guessing.
- The **Tag** routes each cost to the right build. A tag naming two houses
  ("503 and 505 W Spruce") offers an even split, with the rounding remainder
  given to the first build so the parts add back to the cent.
- **Money coming in is never a build cost.** Construction-loan draws and
  supplier refunds are detected and excluded. The sign convention is worked out
  from the file itself, anchored on the draws, and printed BALANCE / TOTAL rows
  are never read as transactions.
- The file's own stated outflow total is compared against what is being
  imported, so a mismatch is visible before anything is saved.

**PDFs** are read too, but only when they contain real text; the structure has
to be inferred, so categories are guessed from keywords. A scanned invoice is
rejected with a message telling you to export CSV instead.

- The PDF is read server-side (`/api/construction/parse-invoice`) with pdf.js;
  text-based PDFs only, up to 10 MB. A scanned photo of an invoice is rejected
  with a clear message rather than silently returning nothing.
- `lib/invoiceParser.ts` finds the priced lines. It recognises a line by the
  money on it, not by column positions, so it copes with differing layouts.
  Totals, sales tax, delivery and handling are never treated as line items —
  counting a subtotal would double the whole invoice.
- Lines marked **safety stock**, *not an order*, *stock item*, *backordered* or
  *no charge* are detected and start unticked, so stock that isn't for that
  house stays out of its build cost.
- Lines are grouped into the project's existing categories (framing, roofing,
  plumbing…) — one expense row per category per invoice, with the full itemised
  breakdown kept in that row's notes.
- **Nothing is saved until you press Add.** The review screen lists every line
  with a tick box, an editable category and an editable amount, and compares
  the counted total against the invoice's own printed total so a misread is
  visible before it reaches your books.
- The PDF itself is filed as a receipt on the largest expense row it produced.

Category guessing is keyword-based, so it will occasionally put a line in the
wrong trade — change it on the review screen before saving. Each house keeps
its own rows, so Leonard's framing and Bells's framing never mix.

## Notes

- **Multi-unit buildings**: the schema supports them via the `units` table. The "Add property" form creates a single default unit; for a duplex you'd add a second unit manually (UI for this comes in Phase 2).
- **All money is stored as `NUMERIC(10,2)`** — no float precision issues.
- **Row-level security is on for every table** — users can only ever see their own rows, even if a query forgets to filter.
- The `(app)` route group is a Next.js convention — it groups authenticated pages under one shared layout (sidebar) without affecting URLs.
