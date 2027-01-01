# SMS due-date reminders

Each day at 09:00 IST, FinLedger texts everyone whose payment is due **that day** and not fully paid:

- **Tenants and regulars, in any category.** The text says "rent" when the category name contains "rent", and "payment" otherwise:
  > Hi Ravi, your Nov 2026 rent of Rs 7,500 for A-1 is due today. Earlier unpaid rent: Rs 15,000. Total due: Rs 22,500.
  > Hi Kiran, your Nov 2026 payment of Rs 1,500 for Car #1 is due today.
- **Borrowers (Lending), for monthly interest.** "Earlier unpaid" covers all of that borrower's active loans:
  > Hi Ramesh, your Nov 2026 interest of Rs 2,000 is due today. Earlier unpaid interest: Rs 2,000. Total due: Rs 4,000.

"Earlier unpaid" and "Total due" only appear when something from before today is still unpaid. A borrower with two loans due the same day gets one text with both added up.

**Optional extra texts** (Settings → Collecting payments, off by default), one each:

- Up to 15 days **before** the due date. Money already paid towards that month is taken off, and a month paid in full gets no text:
  > Hi Ravi, your Dec 2026 rent of Rs 7,500 for A-1 is due on 5 Dec 2026.
- Up to 15 days **after** it, if that month is still unpaid:
  > Hi Asha, your Nov 2026 interest of Rs 1,000 was due on 5 Nov 2026 and is not paid yet.

Amounts are written "Rs", not "₹": a single "₹" switches the whole SMS to Unicode, which fits 70 characters per part instead of 160.

## Payment receipts

Recording a payment (rent/regular **Record payment** or **Mark paid**, lending **Record payment** or **Clear due**) texts the payer right away. The text says which months the payment cleared and what is still due, month by month:

```
Hi Ravi, received Rs 10,000 for A-1 on 16 Nov 2026.
Cleared: Oct 2026 Rs 7,500.
Part paid: Nov 2026 Rs 2,500.
Still due: Nov 2026 Rs 5,000, Dec 2026 Rs 7,500.
Total left: Rs 12,500.
```

- "Still due" lists months billed up to today. Lending covers all of the borrower's active loans, and months shared by two loans are merged into one line.
- Each list shows at most 6 months, then "+N more months". "Total left" always counts everything.
- If the payment is more than what is owed, a line like "Rs 2,500 kept for coming months." is added. "Nothing due now." replaces "Total left" when everything is paid.
- It needs the master switch in Settings, the category's (or Lending's) **Send payment receipts** box and the person's tick box. Editing or deleting a payment sends nothing.
- The text is sent after the payment is saved. If it can't be sent, the payment stays saved, and a message in the corner of the screen says why ("SMS not sent: …" or "SMS failed: …"). The SMS id is `receipt-rent-<paymentId>` or `receipt-loan-<paymentId>`.

The SMS goes out from your own phone through the SMS Push Gateway app (`my_proj/android_in_app`, see its `SETUP.md`).

```
gateway phone's daily trigger, 09:00 IST (GitHub Actions as late backup) ──POST /api/jobs/rent-reminders + X-Job-Key──▶ FinLedger API (Render)
      ──signed push (FCM)──▶ phone running SMS Push Gateway ──SIM──▶ tenant
```

## Who gets a text

- Only accounts that switched on **Settings → SMS reminders and receipts** (off by default). This is the master switch. One phone sends for every account that switches it on.
- Only categories with **Send due-date reminders** ticked (category settings page), and borrowers only while that box is ticked in the **SMS** card on the Lending page. Both are on by default.
- Active agreements and active loans with a due dated today (IST), or on a day the extra texts cover, that still has money unpaid.
- The phone number on the tenant's or borrower's record. A 10-digit number (or one starting with 0) gets `+91`; set `SMS_DEFAULT_COUNTRY_CODE` to change that. Numbers that can't be read are skipped and listed in the job output.
- Each text has a fixed id per month due (`rent-<agreementId>-<month>-<due day>`, `interest-<borrowerId>-<due date>`, the same with `-after`, and `rent-<agreementId>-<month>-<due day>-before`, `interest-<borrowerId>-<due date>-before`). If the job runs twice in one day, the phone drops the repeat.

## Deploy (once)

1. **Database:** migration `4_sms_reminders` adds one column, `User.smsReminders`, default false. Run it with `prisma migrate deploy` along with `3_money_i_owe`. Later migrations: `5_person_sms_reminders` (person tick box) and `6_category_sms` (category and Lending switches, default on). `9_production` adds the extra reminder days, default 0 (off). `prisma migrate deploy` applies whatever is pending.
2. **Render backend environment** (values never go in git):

   | Variable | Value |
   |---|---|
   | `SMS_SERVICE_ACCOUNT_JSON` | the whole Firebase service-account JSON (one line is fine) |
   | `SMS_DEVICE_TOKEN` | device token shown in the phone app |
   | `SMS_SECRET` | signing secret shown in the phone app |
   | `JOB_SECRET` | a long random value, e.g. `openssl rand -hex 32` |

3. **GitHub repo secrets** (Settings → Secrets and variables → Actions):
   - `FINLEDGER_API_URL` = `https://<render-host>/api`
   - `FINLEDGER_JOB_SECRET` = the same `JOB_SECRET`
4. Push `main`. The workflow `.github/workflows/rent-reminders.yml` runs daily. **Actions → Rent reminders → Run workflow** runs it once by hand.
5. **On-time trigger (the gateway phone).** GitHub starts scheduled runs late: in November 2026 the 09:00 IST run started between 16:15 and 17:30 IST. The SMS Push Gateway app (v1.1+) makes the 09:00 call itself. In the app, open **5 · Daily reminders** and fill in:
   - **Job URL:** `https://<render-host>/api/jobs/rent-reminders`
   - **Job key:** the `JOB_SECRET`
   - **Time:** `09:00`

   Then tap **Save** and **Run now** once to check. The last result shows on the screen. See `android_in_app/SETUP.md` §5. GitHub stays on as a backup. Its later run sends nothing new, because the phone drops repeats (same SMS id). If the key leaks, change `JOB_SECRET` on Render and update it in the app and in GitHub.

## Job output

The output is safe to keep in Actions logs: it holds no phone numbers or texts.

```json
{ "date": "2026-11-05", "sent": 3, "skipped": [{ "agreementId": 7, "reason": "phone number not usable" }, { "loanId": 4, "reason": "phone number not usable" }], "failed": [] }
```

- `sent`: Google accepted the push. Whether the SMS was then sent and delivered shows in the phone app's log.
- `401`: wrong or missing job key.
- `503`: the `SMS_*` variables are not set on Render.

## Limits

- GitHub can start scheduled runs hours late, so the gateway phone (step 5) is the on-time trigger. A sleeping Render instance takes up to a minute to wake. Both the phone and the GitHub workflow wait and retry.
- If the phone is off or offline at 09:00, that day's reminders wait for GitHub's late run.
- On a public repository, GitHub pauses scheduled workflows after 60 days without repository activity, and you have to re-enable them.
- Reminders go out on the due date only. There are no "overdue" follow-ups yet.
