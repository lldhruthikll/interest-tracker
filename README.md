# FinLedger

A private ledger for money you collect every month: interest from loans you have given, rent from tenants, passes from parking regulars, and anything else billed at a fixed monthly amount. It also tracks money you owe. Several family members can each keep their own fully separate books, and tenants can get a read-only login to see what they owe.

React + Vite frontend, Node.js + Express API, PostgreSQL through Prisma.

---

## Features

### Lending
- Borrowers and loans: principal, monthly interest, start date, notes / asset details (for example the security held).
- Monthly interest records are created on each due date (a loan started on 15 March is due on the 15th of every month; 31st clamps to month end).
- Payments are applied oldest month first. Edit or delete a payment and the months it paid are recalculated.
- Dashboard shows interest received this month, total collected to date and lending expenses (for example legal fees).
- **Principal returned**: part of the principal can come back at any time. The monthly interest drops with it (same rate, or an amount you type), and the month it happens in is split by days. It is never counted as income.
- **Close loan** works out what is due on that day (unpaid months plus the days since the last due date), records what you received and marks the rest as written off or waived. A closed loan can be re-opened. Loans are never deleted, so everything received stays in the totals.
- Excel export of pending interest, borrower summaries, payments, principal returned and expenses.

### Rent and other monthly income
- Create a **category** per income source and name its parts, for example *Building / Shop / Tenant* or *Lot / Pass / Regular*. Categories can have one level (units only) or two (places and units).
- **Agreements** link a tenant to a unit: move-in date, due day, billed in advance or in arrears, and how a part first or last month is charged (prorated, full or free).
- Rent changes from a chosen month, previous balance carried in from before the app, advances (security deposits) held, and move-out settlement that applies, keeps or refunds the advance and refunds any credit.
- Per-category dashboard (all places or one place): billed and received this month, total collected to date, expenses, pending, overdue, unit status.
- **Expenses** per category, for example a parking gate repair: amount, date, what it was spent on and, optionally, which place. They are shown beside the money collected and never reduce it.

### Paying early and Mark paid
- A payment made before the due date, or several months ahead, is applied to the right months straight away. Months it covers in full show as paid; for tenants, a part month stays as credit until its due date.
- When every month so far is paid, the next month is offered with **Mark paid early**.
- **Mark paid** opens an adding-machine tape that works out the month's sum (due, paid before, this payment, left) and carries any extra into the following months. Drag it, type the amount or use the arrow keys; part payments stay on that month as *Part paid*.
- Each payment shows which months it paid, for example *For: Oct 2026 (part), Nov 2026*.

### Money I owe
- People you borrowed from, with borrowed and repaid entries. A tenant's rent can be passed straight on to someone you owe.

### Across the app
- **Overview** of every ledger: received, total collected to date, expenses, pending, overdue, money lent out, money you owe, and a 12-month chart. Each figure opens the list behind it, and the month strip shows what is due day by day.
- **Collect**: everyone who owes something, most overdue first, with call, WhatsApp, **Mark paid** and undo, one at a time or several together.
- **Analytics**: collected, profit, billed against paid, on-time share, average delay, age of unpaid money, payment methods, a payment record per person, loans, occupancy, expenses and the months ahead, for any period and ledger, compared with the period before. Charts have a table view, and the tables export to Excel.
- **Profit** for a year, by month and ledger: collected plus advance kept, less expenses and principal written off.
- **Remind on WhatsApp**: opens WhatsApp with the unpaid months written out; you press send. With a UPI ID in Settings the message carries a pay link that opens the payer's UPI app with the amount filled in.
- **Statements and receipts** for tenants and borrowers, printed or saved as PDF from the browser.
- **Change history** (Settings): what was added, changed or deleted, with the old and new values. Deleted payments, expenses, *Money I owe* entries and borrowers without loans can be restored from it.
- **Calendar** of every due date, search by name, phone or unit, light and dark themes, phone layouts with a bottom bar and slide-up forms, and an icon when added to a phone's home screen.
- **Hide amounts** (the eye button) covers every figure on that device, except in the boxes you type in; printed statements and messages keep theirs. Paid months can be folded away.
- **SMS** due-date reminders, optional ones some days before and after, and payment receipts through an Android SMS gateway, with switches per account, category, Lending and person. See [docs/sms-reminders.md](docs/sms-reminders.md).

### Accounts and privacy
- Roles: **Admin** (manages family member logins), **Member** (own books) and **Payer** (tenant portal).
- Every query is scoped to the signed-in owner: no one, the admin included, sees another member's data.
- Changing a password signs out every other device; **Sign out other devices** in Settings does it without a new password.
- The tenant portal is read-only and shows only that tenant's units, dues, payments and advance.

---

## How payments are applied

Example: rent of ₹7,500 is due on the 5th. September is paid and ₹2,000 of October is paid. Today is 1 December.

| Payment | Result |
|---|---|
| ₹15,000 | October's ₹5,500 and November's ₹7,500 are cleared. The ₹2,000 left is credit for December. |
| ₹30,000 more, before 5 December | December, January and February are marked paid at once (rent rose to ₹9,000 from January, so ₹6,500 stays as credit). |

Loans work the same way, except that a part-paid month ahead is recorded on that month instead of as credit. Payments never apply beyond 120 months ahead.

---

## Tech stack

| Part | Technology |
|---|---|
| Frontend | React 18, Vite 5, Tailwind CSS 3, React Router |
| Backend | Node.js, Express 4, JWT auth |
| Database | PostgreSQL with Prisma 5 (Neon in production) |
| Hosting | Vercel (frontend), Render (backend) |
| Scheduled job | GitHub Actions calls the reminder job at 09:00 IST (backup to the SMS gateway phone's own trigger) |

## Project layout

```
backend/
  prisma/            schema and migrations (deploy with `prisma migrate deploy`)
  src/controllers/   HTTP handlers per area (lending, agreements, payments, overview, …)
  src/services/      schedule, payment allocation, interest records, SMS receipts
  src/lib/           dates (IST), money (integer paise), owner-scoped DB client
  scripts/           local env loader, create-admin, snapshots, one-off fixes
  test/              node:test suites against a local test database
frontend/
  src/pages/         screens per area (lending, category, overview, owe, payers, portal, settings)
  src/components/    shared UI, payment dialogs, the Mark-paid tape
  src/lib/           formatting, theme, tape arithmetic (+ `tape.check.js`)
docs/                SMS reminders guide, design specs, cutover runbook
```

---

## Local development

### Prerequisites
- Node.js 18 or newer
- PostgreSQL on `localhost:5436` (the `docker-compose.yml` database service, or the `interest_db` container)

### Backend

Local backend commands go through `scripts/local.js`. It loads `.env.local` (or `.env.test` with `--test`) and refuses any database that is not on localhost, so tests can never touch production. The plain `backend/.env` is not used locally.

```bash
cd backend
npm install
cp .env.local.example .env.local      # dev database
cp .env.test.example .env.test        # test database

node scripts/local.js npx prisma migrate deploy   # create or upgrade the dev schema
npm run db:test:reset                             # create the test schema
node scripts/local.js node scripts/create-admin.js --username admin --password <8+ chars> --name Admin
npm run dev                                       # API on http://localhost:5000
npm test                                          # backend test suite
```

There is no default account: create the first admin with `create-admin.js` on an empty database.

### Frontend

```bash
cd frontend
npm install
npm run dev        # http://localhost:3000, /api is proxied to localhost:5000
npm test           # tape arithmetic checks
npm run build
```

Leave `VITE_API_URL` unset for local work so requests go through the dev proxy. If `frontend/.env` sets it to the production API, the local app will read and write live data.

### Docker Compose (local only)

Runs PostgreSQL, the API and an Nginx-served frontend. It needs a `JWT_SECRET` in your shell or a repo-root `.env` (use a throwaway value, never a production secret).

```bash
export JWT_SECRET="$(openssl rand -hex 32)"
docker compose up --build -d
docker compose exec backend npx prisma migrate deploy
docker compose exec backend node scripts/create-admin.js --username admin --password <8+ chars> --name Admin
```

Frontend on `http://localhost:3000`, API on `http://localhost:5000`.

---

## Deployment

### Backend (Render web service)
- Root directory: `backend`
- Build command: `npm install && npx prisma generate`
- Start command: `node src/index.js`
- Migrations are **not** run on start. Run `npx prisma migrate deploy` against the production database when a release adds one (never `prisma db push`). See the [cutover runbook](docs/superpowers/runbooks/2026-11-04-finledger-v2-cutover.md).

### Frontend (Vercel)
- Root directory: `frontend`, framework preset **Vite**
- Set `VITE_API_URL` to the backend URL ending in `/api`

Deploy the backend before (or together with) the frontend when a release changes both.

### Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `DATABASE_URL` | backend | PostgreSQL connection string |
| `JWT_SECRET` | backend | Signs login tokens; use a long random value |
| `CORS_ORIGIN` | backend | Allowed frontend origin(s), comma-separated |
| `NODE_ENV` | backend | `production` on Render |
| `PORT` | backend | Optional, defaults to 5000 |
| `JOB_SECRET`, `SMS_*` | backend | Reminder job key and SMS gateway settings, see [docs/sms-reminders.md](docs/sms-reminders.md) |
| `VITE_API_URL` | frontend | API base URL in production builds |

---

## Backups

A separate private repository backs up the database every day, checks each backup by restoring it, encrypts it and keeps it for 90 days. Its README has the restore steps.

---

## Documentation
- [SMS reminders and receipts](docs/sms-reminders.md)
- [FinLedger v2 design](docs/superpowers/specs/2026-11-04-finledger-v2-design.md) and [Money I owe design](docs/superpowers/specs/2026-11-07-money-i-owe-design.md)
- [v2 cutover runbook](docs/superpowers/runbooks/2026-11-04-finledger-v2-cutover.md)
