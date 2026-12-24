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
3. The tenant signs in at `/cloud/login`. A password pasted with a stray
   space or tab at the end still signs in: the sign-in tries it as typed,
   then without them (`lib/cloud/signInPassword.js`). An unknown username
   is compared against a well-formed cost-12 dummy hash, the same number
   of times, so it takes as long to refuse as a wrong password.

## The database

`lib/mongodb.js` decides the database once, from `CLOUD_DB_NAME`, and every
`client.db(...)` call resolves to it whatever name the code passes. Unset, it
is `velbiz_dev`. The live database is used only where `CLOUD_DB_NAME=velbiz`
is set, which is the production Netlify site and nowhere else. A laptop, even
running `next start`, cannot reach it by accident.

The connection is opened by the first request that needs it, and a failed
start is not kept: a quick failure (the address look-up) is tried once more,
and after that the next request starts afresh (`lib/sharedConnection.mjs`,
guarded by `check:db-connection`). It used to be opened as the server loaded
and kept whatever became of it, so one failed look-up was the answer to every
later request on that server copy: "An internal server error occurred" at
sign-in, and "Please sign in again" for a rep already signed in, until the
copy was replaced. On 23 December 2026 that threw a rep out in the middle of
the day, three hours after signing in, and kept them out for up to 25 minutes.
The cause was found by refusing the first look-up in a local run, which gives
exactly that; the live server's own log was not to hand, but the rep's failed
tries had left nothing in the sign-in counter, which is kept in the same
database.

A database that does not answer is never read as "signed out".
`getCloudUser()` throws `SessionUnavailableError`, which a route's own catch
answers with 500; the field app's routes answer 503 `unavailable`, which the
phone treats as no signal, keeping the plan on screen and the tap to send
again.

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
module lists in step), `check:batches` (the batch and expiry rules, and that
every stock writer applies them) and `check:invoice` (invoice arithmetic, see
Invoicing below). Lint turns off `react-hooks/set-state-in-effect` for the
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

## Packs and loose units

An item is counted in its `unit` (say Pcs), and may also be bought and sold
by a pack: `packUnit` (say Box) of `unitsPerPack` (say 100). The rules are in
`lib/cloud/inventory/units.js` (pure).

- **Stock is always in the base unit.** Every `erp_stock_moves.qty` is
  pieces. A line in boxes moves `qty x unitsPerPack`, so 60 Box and 6000 Pcs
  draw on the same 6,000 pieces, and a shortfall reads "6,000 Pcs (60 Box)".
- **Prices are per base unit on the item and the batch** (MRP, cost, selling
  price). Each document line shows them per its own unit: MRP 6.64 a piece is
  664.00 a box. Changing a line's unit rescales its rate and MRP.
- The base unit cannot be renamed once the item has stock moves (409): the
  numbers already counted would change meaning. Price changes are fine.
- An item with no pack has factor 1, so everything written before behaves as
  it did.

## Invoicing

Settings, Invoicing, stored as `tenants.invoiceSettings`
(`lib/cloud/invoice/settings.js`). **Absent means the old behaviour**: A4,
calendar-year numbers, no stock issued by the invoice. New signups get
financial-year numbering only.

| Setting | What it does |
|---|---|
| Wholesale layout, paper size | `A5L` prints A5 landscape with the wholesale layout (`lib/templateEngine/wholesale.js`): batch, expiry, MRP, manufacturer, pack, free quantity, discount, GST by line and by rate, the buyer's drug licence, bank details. This is the default; each invoice picks its own paper with the switch at the top of the form, and an issued invoice can still change it from the Documents list (paper is a print option, not an amount). A5 landscape holds 4 item lines on the first page and A4 holds 28 (`PAPER_SIZES.fits`); longer bills run on, and the form says so. |
| Columns | MRP, free quantity and line discount are defaults for a new invoice; each invoice turns them on or off, and an empty column is never printed. |
| Numbering | `fy` gives `VCN-INV-26-27-0001` from an atomic counter in `erp_counters`, taken only when the invoice is issued, so drafts leave no gaps. The prefix is `branding.docPrefix`. No slashes, because the number is a URL path segment. |
| Round off | The net amount is rounded to the rupee; the round off is stored, printed and posted to the Round Off ledger. |
| Issue stock on invoice | Issuing takes paid and free quantity out of the chosen batch, or earliest expiry first, one printed line per batch. An invoice whose stock cannot be covered is not issued and takes no number. |
| Terms & conditions | `terms`: plain text as typed, line breaks kept, up to 2000 characters. Each new invoice starts with it and can change it, even after issue. A leading "Terms & Conditions:" line becomes the box heading; numbered clauses wrap under their own text. |
| UPI payment | `upiId` (checked: `name@bank`) and `upiName`. The invoice prints a QR that opens the payer's UPI app with the net amount and invoice number filled in (`upi://pay?pa=...&am=...&tn=...`), plus the ID in text. A cancelled invoice prints none. |

**The money is computed on the server**, in `lib/cloud/invoice/calc.js` (pure),
whatever the browser sends:

- Tax is worked out per rate slab on the taxable value, CGST and SGST each
  rounded once (as GSTR-1 reports it), then given back to lines starting from
  each line's own rounded tax, so a line prints exactly what a calculator gives.
- A bill discount is spread over the lines before tax. Freight is taxed at the
  highest rate on the bill.
- IGST or CGST and SGST is decided from the buyer's GSTIN state code, then the
  chosen place of supply, then the seller's state. There is no IGST checkbox.
- `taxable + tax + roundOff = grandTotal` to the paisa, for every invoice.
  `check:invoice` reproduces a real supplier bill and 3000 random invoices.
- Where line taxes differ from the slab total by a paisa, the paisa goes to
  the line whose rounding made it, so 1,500.00 at 5% prints 75.00, not 75.01.

**The seller's address prints on two lines**: the street (`contact.address.line1`), then the landmark (`line2`), city, state and PIN, from `postalAddressText` in `lib/cloud/address.js`. Settings has a Landmark / Area field for `line2`; saving Settings used to drop it.

**QR codes are drawn on the server** (`qrSvg` in `lib/pdfUtils.js`, from
`qrcode-generator`), as inline SVG. They used to be fetched from a public QR
service, which sent every invoice's secret view link to a third party.

**Every invoice writer goes through `lib/cloud/invoice/issue.js`**: New
Invoice, Sales Orders' Invoice, and the recurring-invoice cron. `check:invoice`
fails the build if a route inserts into `tenant_documents` without it.

**An issued invoice is locked.** Lines, customer, discounts, freight, tax and
number cannot change (409); due date, notes, transport references and print
options can. To undo one, Cancel it on the Documents page: stock is returned
(`invoice_cancel` moves), the voucher is reversed, and the number stays in the
series marked cancelled. An invoice with a payment or a note against it cannot
be cancelled; issue a credit note instead. A cancelled invoice is left out of
every report, and `check:invoice` refuses an invoice query that filters
`status: { $ne: 'draft' }`, because that would count it.

Invoices saved before this (`calcVersion` absent) keep their stored totals;
they are re-priced for display only.

**Purchases are booked against the supplier's bill.** Receiving a PO asks for
the bill's number, date and net amount. The vendor is credited the net amount
(what you will pay), the difference from the PO total goes to Round Off, and a
difference of a rupee or more is refused because then the PO does not match
the bill. The voucher is dated the bill date and its reference is the bill
number, so it lines up with GSTR-2B. The GST summary counts input tax from
received orders only, in the month of the bill; output tax comes from each
invoice's stored rate slabs, so bill discounts and freight are included.

**The rupee sign in PDFs.** The serverless Chromium that renders PDFs on
Netlify has no font with U+20B9, so a ₹ came out blank there while the same
PDF looked right on a Mac. The wholesale template carries the glyph itself:
`lib/templateEngine/rupeeFont.js` is Inter (SIL OFL) cut to that one
character, about 2 KB, as a data URI with `unicode-range: U+20B9`, first in
the body font stack. Any new template that prints ₹ needs the same two lines.

**What the paper looks like is measured, not assumed.** Chromium lays a printed
page out in whole pixels but cuts it at the exact printable width. Until
December 2026 every A4 invoice lost most of its right-hand borders to that
fraction of a pixel, and neither the screen nor the HTML showed it. So the
wholesale layout is drawn on a grid of whole pixels, with a sheet of its own
width that always fits inside the cut (`GRID` in `wholesale.js` explains the
rules, including why a fine line is an inset shadow and why each row draws its
own line), and the classic layout leaves its last pixel empty. Any new printed
page needs one or the other. `npm run check:print` prints 27 documents the way
the PDF route does (`pdfOptions`), with the live server's own font, reads each
PDF back as shapes, and fails if a border is cut, a margin is uneven, a line is
broken, or a page holds fewer lines than `PAPER_SIZES.fits` promises.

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

## Field sales

A phone app for sales reps at `/cloud/field`. The admin plans each rep's day
of hospitals and clinics on the desktop dashboard. The rep starts the day,
checks in and out of each place, records who was met and what came of it, and
makes quotes and invoices from the inventory. The admin sees every visit live
and gets an alert at each check-out.

**The role and its fence.**

- An employee gets a field login from HR, Employees, Create login, "Field
  sales". The account is a `tenant_users` row with `role: 'field'` and the
  employee's `employeeId`, and it counts against the same sub-user seats as a
  custom role.
- `field` has no module rights, so `hasPermission` is false for every module.
- `getCloudUser` refuses a field session on every route except
  `/api/cloud/field/*` and `/api/cloud/auth` (`lib/cloud/field/fence.js`).
  This is the one place every API route passes through, so a rep cannot reach
  items (cost prices), documents, the ERP home figures or the admin field
  pages, even on routes that only check for a session.
- Rep routes use `getFieldUser` (`lib/cloud/field/auth.js`): role `field`, an
  active employee record, and the tenant's `field` entitlement. Every query is
  scoped by the tenant and the session's `employeeId`, never by the request
  body. Another rep's visit answers 404.
- Admin routes live under `/api/cloud/erp/field/*` and check
  `permissionDenied(user, 'field')`. `isAdminRole` replaced `role ===
  'custom'` in the theme and account routes, so a new role is refused there
  by default.
- Signing in as a rep, or opening the dashboard as one, is a full page load
  to `/cloud/field` (`window.location`), so that page's own headers apply.
- **One phone at a time.** A field sign-in writes a new session id to
  `tenant_users.fieldSession` and into the token; `getCloudUser` refuses a
  field token without the account's latest id (`fieldSessionCurrent` in
  `lib/cloud/field/fence.js`), so the phone signed in before stops at its next
  tap. It is sent to `/cloud/login?ended=elsewhere`, which says the login was
  used on another phone (`replacedFieldSession` gives the reason; it grants
  nothing). The login page sends a random id the browser keeps for itself, and
  the office gets a `field_new_device` alert when the login moves to a
  different phone or browser, not when the same one signs back in. The board
  shows the one device each login works on. A field token from before this
  rule has no id and is refused once: the rep signs in again.

**The phone.** `next.config.mjs` gives `/cloud/field` its own CSP with
`manifest-src 'self'` and `Permissions-Policy: geolocation=(self),
camera=(self), microphone=()`, declared after the site-wide headers, which
turn both off everywhere else. The app installs from the browser's "Add to
Home screen" (manifest at `/cloud/field/manifest.webmanifest`, icons in
`public/field/`). Location is read only on a tap: Start day, Check in, Check
out and End day. There is no background tracking.

**The Map.** `/cloud/field/map`, opened from Today (a Map button, and a Map
link on each pinned stop), is not a tab. It draws the day's stops as numbered
pins (the Today numbers) on OpenStreetMap tiles through Leaflet, at each
customer's current pin (`mapPin` from `/api/cloud/field/today`, since a
visit's place snapshot can predate the pin). While the screen is open it
follows the phone (`watchFix`) to draw "You are here", sort the stops nearest
first, and offer "Check in here" when the rep is inside a stop's check-in
circle on a fix of 150 m or better. The watch starts by itself only when the
phone already allows location, stops when the screen closes, and the
position is never sent: `check:field` fails if either map file sends
anything. Tile images are allowed in the CSP of the whole field app and the
whole dashboard, not per page, because a CSP belongs to the document and both
apps change pages without reloading.

**History, and correcting a finished visit.** The rep's History tab
(`/cloud/field/history`, `GET /api/cloud/field/history`) lists his own finished
visits, newest first, by date or one line per hospital, and a search matches
every word against the hospital, the area, the notes and the people met
(`lib/cloud/field/historyRules.js`; what is typed is escaped, never a pattern).
A planned visit shows his earlier notes for that place before he goes in
(`earlier` on the visit GET), and Today shows each stop's last visit. A
finished visit stays editable on any day: edits are held on the screen and
saved with one "Save changes" button (a visit still being recorded saves as it
goes), the PATCH stamps `editedAt`, and a finished visit never loses its
outcome. Only the rep's own visits are ever returned, scoped by the employee id
in his session.

**The price list in Sell.** The December 2026 price list is loaded into the item
master (`tenant_products`) by `priceListKey`: brand in `manufacturer`, plus
`section`, `types`, `listName`, `listOrder`, rate ex-GST per piece in
`defaultUnitPrice`, MRP, and the box as `unitsPerPack`. Items with no stock can
be quoted; the office issues invoices as before. The rep's Price list
(`/cloud/field/sell/prices`) and the quote builder search every word across name,
brand, types and section, show what is in stock first, and give each brand's
count as a chip. Supplier costs are never loaded or sent (`check:field`).

**Pins read off a public map.** A place loaded from public listings
(OpenStreetMap, MapmyIndia) before anyone has stood there carries
`geo.source: 'public_map'`. Such listings are usually right to a few tens of
metres and sometimes a street out, so the pin is held loosely
(`isApproxPin` in `lib/cloud/field/geo.js`): its check-in fence is 1 km, not
300 m; Directions go by the place's name and address, so Google Maps finds
its own listing; landing on it or checking out far from it raises no
location warning; and the rep's first check-in within the fence on a good fix
replaces it (`pinPlace`), keeping the old one as `geoPublicMap`. The Map's
"You're at" still needs 300 m. Both apps tell the reader such a pin may be a
little off.

**VelBiz Mobile.** `/cloud/mobile` is the owners' phone app: the field team
live (where each rep is now and since when, the next stop, every stop of the
day with who was met, numbers, notes, outcome, photos, quotes and invoices),
the day on a map (the rep's last check-in or check-out as a blue dot, a dashed
line through the places in the order reached), quotes and invoices with what
is owed, stock and prices with batches, and the hospital book. It installs to
a home screen (its own manifest; an iPhone is shown Safari's three steps,
Android gets Chrome's install) and has its own sign-in screen, so the
installed app never leaves its window. Any owner or admin login works; a
field login is sent to `/cloud/field`. It only reads, from the same routes
the dashboard uses; `check:field` fails if any of its files writes anything
but sign-in and sign-out. Live and Map share one board load in
`MobileShell`, refreshed every 30 seconds while the app is on screen. It
reads nobody's location.

**Data.**

| Collection | One per | Holds |
|---|---|---|
| `erp_field_visits` | stop | The place snapshot, the admin's purpose note, status (planned, in progress, completed, skipped), check-in and check-out with server time, device time and fix, the travel leg, time on site, outcome, notes, contacts, photo ids, documents made there, follow-up date, flags. |
| `erp_field_days` | rep and day | Start and end fixes, the km the rep gave (`travelled`) and cached totals. Start day marks the rep present in `erp_attendance` with `source: 'field'`; a row the admin marked by hand is never overwritten. |
| `erp_field_media` | photo | Visiting cards: JPEG made on the phone at a 1280 px edge, refused over 400 KB or when the bytes are not an image, at most 4 a visit. Its own collection so it can move to object storage. |
| `erp_notifications` | alert | `audience` (the admins, or one user), kind, title, body, link, `readBy`. |

Customers gain `placeType`, `area`, `geo` (from a Google Maps link when the
place was made from one, otherwise set by the first check-in with an accurate
fix; `geo.source` says which), `mapsUrl` and `fieldContacts` (people met,
one per phone number).
Documents gain `createdBy`, `clientId`, `visitId` and `approval`.

**The numbers** are pure functions in `lib/cloud/field/geo.js` and
`metrics.js`, which `check:field` tests by hand-worked values.

- A day is an IST date key (`Asia/Kolkata`); the server runs in UTC.
- The geofence is 300 m from the place's pin after subtracting the fix's
  accuracy. Further away, the rep types a reason and the visit is flagged;
  the rep is never stopped.
- A tap that waited in the phone's queue keeps its device time if it arrives
  between a minute and 12 hours late, never earlier than the previous event.
- Travel is from the previous check-out (or the day's start) to this check-in.
  Distance is straight-line km and is labelled so; road distance needs a Maps
  key.
- **Location warnings** (`locationWarnings` in `lib/cloud/field/geo.js`). A
  web page cannot read Android's mock-location flag or whether developer
  options are on; only an installed app can. So each Start day, check-in,
  check-out and End day is checked for what it gives away by itself: sent
  from a computer (`describeDevice` in `lib/cloud/field/device.js`, from the
  client hints or the user agent; a desktop browser's developer tools can set
  any location), a move faster than 130 km/h over 2 km or more since the last
  location, exactly the coordinates given at another place that day, a fix
  within 1.5 m of the place's map pin, and a check-out (not typed in) beyond
  the geofence. They are stored as `warnings` on the visit or the day, outside
  `checkIn`/`checkOut`, so `publicVisit` never carries them to the phone; the
  office's routes use `officeVisit`. They show on the board, in the visit
  drawer, in the reports' CSV and in the check-out alert. Each is evidence to
  weigh, not proof, and none of them stops a tap.
- A check-in on a day never started starts it there. End day checks out of a
  visit still open. A check-in after End day opens the day again: the board
  shows the rep at the place, End day closes it once more and attendance takes
  the later time, and the earlier end stays on the day in `reopened`, shown on
  the board.
- **Km travelled, as the rep gives it.** End my day asks roughly how many km the
  rep travelled: a number box, and a note for words. Something must be entered
  (0 will do), but only the phone insists: the route never refuses a day for
  want of it, because a tap waiting in the phone's queue would be lost with the
  refusal. `readTravelled` (`lib/cloud/field/constants.js`) reads it on both
  sides: the first number is the distance, words are kept in the note as typed,
  and over 1,000 km is not believed. It is kept on the day as `travelled`,
  outside `end`, so a day opened again keeps it, and the ended day on Today can
  add or change it (the same route). The day's summary carries it as
  `enteredKm` and `enteredNote`, always shown as entered and never mixed with
  the straight-line km: on the board, in the reports, in VelBiz Mobile and in
  the day-ended alert.
- **The rep never waits on the GPS or on Telegram.** Check in and check out are
  two steps (`lib/cloud/field/checkIn.js`). The tap posts `fixLater: true`: the
  visit opens (or closes) at once with the tap's time, and the phone shows the
  next screen straight away. The GPS is then read in the background and sent to
  `check-in/location` or `check-out/location`, which judge it as the one-step
  check-in did: distance from the pin, off-site, the leg's km, a first pin,
  warnings. A fix is taken once (`fixPending` guards it). Far from the pin is
  recorded and flagged at once and the reason is asked for afterwards; until it
  is given the board says "no reason given yet". A location that never arrives
  is flagged too. Older phones that send `fix` with the tap still work. Every
  alert raised by a rep's tap is stored before the response and sent to
  Telegram after it (`notify(db, n, { background: true })`, next/server
  `after()`). Check-ins alert the office too (`visit_checked_in`, on by
  default in Config, Alerts).
- **The app opens from the phone.** `components/field/cache.js` keeps who the
  rep is and today's plan in localStorage, keyed by user and date; Today and a
  visit draw from it first and ask the server in the background, and a stop the
  office added since shows with a notice. A fresh sign-in and sign-out clear it.
- **Follow-ups.** A completed visit with the outcome "Follow-up needed" is
  listed in the planner on its follow-up date (or later, until the place is
  planned again; undated ones for a week) as "Follow-up needed", with Add. The
  stop it makes carries `followUp: { visitId, date, outcome, notes }`, shown on
  the phone, the planner and the board.
- **Sharing a quote or invoice** puts the PDF first: it is fetched as soon as
  the buttons show (a phone opens its share sheet only straight after a tap),
  then shared as a file. The digital link is a separate button.
- **The board** draws its list, then loads every stop's map links, photos and
  documents in one call (`/api/cloud/erp/field/board/details`); a stop opens in
  place with them already there.

**Invoices from the field wait for approval.** A rep's quote is issued and
numbered at once, and the admins get a `quote_sent` alert. A rep's invoice is
a draft with `approval.status: 'pending'`, so it takes no number, moves no
stock and posts no voucher. It shows on Documents under "Pending approval".
Issuing it there approves it and tells the rep; "Send back" opens a dialog for
a note of up to 300 characters and returns it
(`/api/cloud/documents/[id]/send-back`). Both the dashboard and the field app
create documents through `lib/cloud/invoice/create.js`.

**Prices a rep sets.** Each line starts at the item's list price, read from
the item record on the server. The rep may type a selling price instead, per
the line's unit and before GST; that is how a quote goes out for an item with
no list price yet. The route reads it only through `repPrice()`
(`lib/cloud/field/constants.js`): a blank box means the list price, and
zero, a negative, anything that is not a number or anything over one crore is
refused with a 400, never quietly replaced. Every price that differs from the
list is recorded on the document as `repPrices`, with the list price beside
it; Documents shows "N prices set by" the rep, and the alert says how many
are below the list. MRP, GST rate and discounts come only from the records. A
quote cannot go out with an unpriced line; an invoice can, and the office
prices it when issuing.

**Open quotes.** A quote can be made with no customer (`openQuote: true`,
quotes only; an invoice always needs a customer). It carries the seller's
details, the items and the prices, for a walk-in or to send ahead. The A5
layout leaves the Bill to block out, the A4 layout says "Open quotation", and
so does the public document page.

**Places from a Google Maps link.** Add visit on the phone and Add new place
in the planner take a pasted Maps link and fill the form from it; anything
already typed is kept.

- A long link is read in `lib/cloud/field/mapsLink.js`, which is pure. The
  name and address come from the path or the query. The pin comes from
  `!3d!4d` (the place), an embed's `!2d!3d`, or a dropped pin's
  `?q=lat,lng` or `8°43'59.1"N`. The `@` map centre is used only on a
  place link or a bare map view: on a directions or search link it is the
  middle of the route or the results, and pinning it would flag honest
  check-ins.
- A short link (`maps.app.goo.gl`, `goo.gl/maps`) is followed on the server
  by `mapsResolve.js`: by hand (`redirect: 'manual'`), at most 4 hops of 5
  seconds, and only while every hop is a Google short host. A consent-page
  redirect is unwrapped from its `continue` address, not fetched. Nothing
  else is ever requested, so a link cannot point the server at an internal
  address or another site, and only the parsed fields leave the resolver.
  A connection dropped before Google answers is tried again, up to three
  attempts 200 ms apart; a timeout is not.
- Google is a third party, so this fails open: when it does not answer, the
  form asks for the details to be typed. `places/from-link` (rep and office)
  allows 30 reads a user per 10 minutes (`LIMITS.mapsLink`).
- A place made this way stores `geo.source: 'maps_link'` and `mapsUrl`. Its
  first check-in is measured against that pin, and Navigate opens the link
  when there is no pin.

**The Field board** (`/cloud/dashboard/field`) is written to be read
without opening anything, and to be accurate about what it does not know.
- Stops run **as visited** (by check-in time), so each travel leg sits under
  the stop it came from and names it; "As planned" is a switch. A leg over an
  hour is marked as a long gap.
- One row per stop: time in and out with minutes on site, the place, the
  person met, the outcome as a badge (icon and words), the next step and the
  notes. Anything the rep did not record says so in words ("Not recorded",
  "No notes"); nothing is left blank.
- Six figures per rep, one of them **Report detail** (visits with notes,
  with a named person, with a card photo). Filters: each outcome, Location
  issue (`visitFlags`) and Report incomplete (`reportGaps`).
- A row opens to three columns (at the place, what the rep recorded, the
  place with its last 120 days of visits, from `officeDetails.js`) and the
  **office note**. The Reports drawer shows the same panel.
- **Open follow-ups** tab: every "Follow-up needed" visit not yet answered
  (`followupRules.js`): answered means visited again or marked done by the
  office. Most urgent first; the office can set the date, mark it done, or
  plan the visit (the planner takes `?date=&employeeId=`).
- `PATCH /api/cloud/erp/field/visits/[id]` takes only `officeNote`,
  `nextFollowUp` and `followUpClosed`. The office note is in `officeVisit`
  and never in `publicVisit`: the phone does not see it.
- Reports close a day that was never ended at now, not at midnight, so a
  visit in progress is not counted to 11:59 pm.

**Dashboard styles.** Every selector in `fieldOffice.css`, `bell.css` and
`fieldAlerts.css` starts with `.vc-app` and then the file's own class.
`components/ui/app-reset.css` sets buttons and links to a transparent
background and `color: inherit` at (0,1,1), which beats any one-class rule;
that is why the dashboard's field buttons once showed white until hovered.
`check:field` fails on a selector that does not start this way.

**Alerts.** Kinds: visit completed or skipped, day started or ended, an
invoice awaiting approval and a quote sent, and for the rep, approved and sent
back. `notify()` (`lib/cloud/notify/`) stores the alert, then sends it
to every admin who has linked Telegram and left that kind switched on. The
send waits at most 3.5 seconds and fails open, so a check-out never waits on
Telegram. The dashboard bell polls every 30 seconds and shows a browser popup
when the tab is hidden and permission is given. To link Telegram: Config,
Alerts, Connect Telegram opens the VelBiz bot with a one-time code (valid 15
minutes); press Start in Telegram, then Verify. Verify reads the bot's
pending updates and binds every waiting code, so two admins linking at once
both succeed.

**Testing on a laptop.** On `localhost` the field app shows a "Testing
location" bar at the top of each screen; Change opens the picker: stand 40 m
from a planned place, 2 km away, walk on, or type a position. To use a real phone's GPS and camera against a laptop server,
connect it by USB and use port forwarding in `chrome://inspect` to
`localhost:4100`; Chrome on the phone then treats it as a secure origin.

`check:field` covers the arithmetic, the fence, that every rep route calls
`getFieldUser` and every admin route checks the `field` permission, that no
rep response carries cost prices or bank details, the rules for prices a rep
sets and for open quotes, the dashboard style scope, the field headers, and
Maps links: the parser against real link shapes, the host rules, and the
resolver against a fake Google that redirects to an internal address, to a
consent page, in a loop and to an oversized link. `check:invoice` covers how
an open quote prints.
