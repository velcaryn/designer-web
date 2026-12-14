# VelBiz Cloud

The ERP (invoicing, accounting, CRM, inventory, HR) sold as VelBiz Cloud. It
was built in the Velcaryn repo as "Velcaryn Cloud" and moved here in September
2026. The marketing page for it is `/cloud`; everything below is the product.

## Where it lives

| Path | What |
|---|---|
| `app/(erp)/layout.js` | The ERP's own root layout. Separate from the site's so Tailwind and the ERP's reset never load together; moving between them is a full page load. |
| `app/(erp)/cloud/login`, `app/(erp)/cloud/dashboard/**` | The tenant app. |
| `app/(erp)/cloud/doc/[docNumber]/[secretKey]` | The public link a tenant sends a customer. |
| `app/(erp)/admin/**` | The admin area: approve signups, manage tenants. Google sign-in with the velbiz.com Google account's OAuth client; allow-list in `lib/auth.js`. |
| `app/api/cloud/**`, `app/api/admin/cloud/**` | The APIs. |
| `app/api/cron/generate-recurring-invoices` + `netlify/functions/scheduled-recurring-invoices.js` | Hourly recurring invoices. |
| `components/cloud-app/`, `components/dashboard/`, `components/admin/` | ERP components. (`components/cloud/` is the marketing page's.) |
| `lib/` | `mongodb`, `cloudAuth`, `permissions`, `cloud/entitlements`, `cloud/accounting/*`, `templateEngine`, `pdfBrowser`, and helpers. |
| `app/global-not-found.js` | The 404 for unmatched URLs, needed because there are two root layouts. |

## How a tenant comes to exist

1. A business fills in `/cloud/onboarding`. `app/api/cloud/onboarding` records
   it as a tenant with status `pending_approval` (`lib/cloud/pendingTenant.js`)
   and sends the Telegram alert.
2. An admin approves it at `/admin/cloud/requests`, setting the username,
   password, document prefix and brand colour. Only now can anyone sign in.
3. The tenant signs in at `/cloud/login`.

## The database

`lib/mongodb.js` decides the database once, from `CLOUD_DB_NAME`, and every
`client.db(...)` call resolves to it whatever name the code passes. Unset, it
is `velbiz_dev`. The live database is used only where `CLOUD_DB_NAME=velbiz`
is set, which is the production Netlify site and nowhere else. A laptop, even
running `next start`, cannot reach it by accident.

Indexes: `node --env-file=.env.local scripts/setup-indexes.cjs` (idempotent).

## Environment variables (Netlify, production)

| Variable | Value |
|---|---|
| `MONGODB_URI` | The Atlas connection string. |
| `CLOUD_DB_NAME` | `velbiz` |
| `CLOUD_JWT_SECRET` | A long random string, not shared with anything else. Required: without it production refuses to sign anyone in. |
| `NEXTAUTH_SECRET` | A different long random string, for the admin sign-in. |
| `NEXTAUTH_URL` | `https://velbiz.com` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | A Google OAuth client whose authorised redirect URI is `https://velbiz.com/api/auth/callback/google`. |
| `CRON_SECRET` | A long random string; the scheduled function sends it to the cron route. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SITE_HOST` | Already set for the site's forms. |

## Checks

`npm run verify` includes `check:accounting` (the general-ledger guards) and
`check:entitlements` (plan ceiling enforced before the owner bypass, and the
module lists in step) and `check:batches` (the batch and expiry rules, and that
every stock writer applies them). Lint turns off `react-hooks/set-state-in-effect` for the
ERP folders only; see `eslint.config.mjs` for why.

The other scripts are for development data and diagnosis and default to
`velbiz_dev`: `seed-analytics-demo.cjs`, `update-seed-costprice.cjs`,
`backfill-unposted-invoices.mjs`, `migrate-cashbook-to-vouchers.mjs`,
`fix-duplicate-vouchers.mjs`, `fix-logo-backdrops.mjs`,
`run-business-cycle.mjs`, `render-sample-pdf.mjs`, and the browser checks
`verify-accounting*.mjs` and `snapshot-accounting.mjs` (which expect
`npm run dev` on port 4000).

## Batch and expiry tracking

For tenants whose stock comes in lots: medicines, medical devices, food,
chemicals. Two settings per tenant, under Settings, Batches & Expiry, stored
as `tenants.inventorySettings`:

- `batchTracking`: every stock move names a batch, and stock is counted per
  item, warehouse and batch.
- `expiryTracking`: every batch carries an expiry. Needs `batchTracking`.
- `expiryAlertDays` (default 90) and `blockExpiredIssue` (default on).

**Absent means off.** A tenant with no `inventorySettings` behaves exactly as
before, so this shipping changed nothing for anyone. New signups whose business
type is Distribution or Manufacturing get both settings on
(`lib/cloud/pendingTenant.js`), and the admin approval screen shows them as
two boxes to change before approving.

**Where the rules live.** `lib/cloud/inventory/batches.js` (pure, no imports)
holds them; `lib/cloud/inventory/stockServer.js` loads settings and balances.
Every writer to `erp_stock_moves` goes through the second, and
`check:batches` fails the build if one does not:

| Writer | With tracking on |
|---|---|
| Inventory, Record Stock Move | A receipt needs a batch (and an expiry). An issue with no batch chosen is split across batches, earliest expiry first. A negative adjustment names its batch. |
| Inventory, Import CSV | Optional `batch` and `expiry` columns; each row checked against the balances plus the rows above it. A bad row is skipped and reported by number. |
| Purchases, Mark Received | Batch, expiry and quantity per line; a line can arrive as several batches. All lines are checked before anything is written. The received quantity may differ from the ordered one, and the PO history says so. |
| Sales Orders, Fulfil | Issued earliest expiry first. The dialog previews the batches (`GET .../sales/orders/[id]/allocation`). Any shortfall refuses the whole fulfilment. The batches are written onto the order's lines, copied to the invoice, and printed under each product. |

**Facts worth knowing:**

- An expiry typed as a month (`10/2031`, `2031-10`) is stored as the last day
  of that month, which is how packs are read.
- One batch of one item has one expiry, wherever it sits. A second receipt of
  the same batch inherits it; a different date is refused.
- Stock received before tracking was on stays, as "No batch", and is issued
  after every dated batch. Nothing is rewritten when the setting changes.
- Expired stock is never issued while `blockExpiredIssue` is on, but it can
  always be written off with a negative adjustment on that batch.
- Index: `erp_stock_moves_item_batch` in `scripts/setup-indexes.cjs`.

## Velcaryn Connect posts its books here

A hospital on Velcaryn Connect can keep its books in VelBiz Cloud. Connect
states its bills, payments, refunds and insurance settlements as balanced
vouchers and posts them into the hospital's VelBiz Cloud company.

- **The key.** Config, Integrations: an owner or admin with config and
  accounting makes a key (`vbz_cnx_` and 32 random bytes), shown once. Only
  its SHA-256 is stored (`erp_integration_keys`, unique on `keyHash`), with
  its last four characters, who made it, when it was last used, and when it
  was revoked. At most five live keys per company; a revoked key stops working
  on its next use. Making and revoking are audited.
- **The calls** (`app/api/cloud/integrations/connect`), each with
  `Authorization: Bearer <key>`, rate limited per IP before the key is looked
  at and per company after, and refused unless the company is active and its
  plan includes accounting:
  - `GET whoami` answers `{ tenant: { name } }`, so the hospital sees where its
    books will go.
  - `POST vouchers` takes `{ source: { system: 'velcaryn-connect', hospital },
    vouchers: [...] }`, at most fifty and two megabytes a call, and answers
    for each voucher: `posted`, `exists`, or `refused` with the reason.
- **Each voucher** is checked (type, a real date, 2 to 60 entries, amounts to
  the paisa that balance, a group this company has), given its ledgers (an
  existing one of the same name in the same group is used, one in another
  group refuses the voucher, a missing one is created), and posted through
  the voucher engine with `sourceRef` `connect:<hospital>:<Connect's
  reference>`, so the same voucher sent twice is one voucher.
- **Fixed alongside:** `createLedger` built its duplicate-name check from the
  name unescaped, so a name with brackets or a dot did not match itself and
  the same ledger could be made twice.
