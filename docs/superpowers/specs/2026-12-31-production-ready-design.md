# Production-ready round: Design and plan

Date: 2026-12-31
Status: approved in chat (rule C, loans close-only, Priority 2 without files)

## Why

Money already received must never leave the totals, records must survive mistakes and outages, and collecting should be easier.

## Rules

### Loans are closed, never deleted
1. No loan can be deleted. A borrower with a loan or a payment can't be deleted either.
2. **Close loan** settles it on a date: principal returned, interest received. Interest not received is waived, principal not returned is written off. Interest already received stays in every total.
3. A settled loan's payments are locked. **Re-open** undoes the settlement (principal, waived interest); the payment itself stays recorded.

### Principal repayment, interest split by days (rule C)
4. `Loan.principal` and `Loan.monthlyInterest` are always the current values. Each repayment keeps the interest before and after it.
5. A month's interest is split by the days before and after each repayment, rounded to the rupee. ₹1,000 → ₹600 on 20 Dec, due on the 10th: 1000×10/31 + 600×21/31 = ₹729.
6. New monthly interest defaults to the same rate on what is left, and can be edited.
7. A repayment can't be in the future, before the loan, or before the previous repayment. Only the latest can be undone.
8. A month already paid above its new amount is left alone, and the screen says so.
9. Returned principal is never income. It is shown on its own.

### Safe delete and change history
10. Deleting a payment, expense, borrower with no history, person in Money I owe, or one of their lines saves a full copy in the same transaction. **Restore** puts it back.
11. Every create, edit and delete by the owner is listed in Settings → Change history with old and new values. History starts at release.

### Sessions
12. Changing or resetting a password signs that person out everywhere else. **Sign out other devices** does the same without a new password.

### Reminders
13. SMS before and after the due date: N days each, 0 = off, off by default. Same switches as the due-day SMS.
14. WhatsApp: a link that opens the chat with the message filled in; the owner presses Send. With a UPI ID in Settings, the message carries a pay link. The link is signed, so nobody can make one for another UPI ID.

### Statements, profit, phone
15. Statements and receipts are print pages: the browser saves them as PDF, so any script or language in a name prints correctly.
16. Profit = collected + advance kept − expenses − principal written off, by month and ledger. Archived categories are included.
17. Expenses are added to the Excel exports.
18. Tables become cards on phones. The app gets an install icon.

### Backup
19. Daily, from a separate **private** repo: dump, restore into an empty database, compare row counts, encrypt, keep 90 days. Any failure fails the run, and GitHub emails the owner.

## Approaches

- **Delete = copy then delete (chosen).** Hiding rows would need every total to skip them; one miss gives a wrong figure.
- **History from the owner-scoped client (chosen).** It is the one place all owned writes pass. Logging in each of ~40 handlers would miss some.
- **Print pages (chosen)** over a PDF library: no new dependency, and Indian scripts work.

## Not in this round

File uploads, automatic WhatsApp sending, native apps.

## Build order

1. Migration `9_production` (all columns and tables).
2. Interest split, principal repayment, settle, re-open.
3. Change history, delete copies, restore.
4. Session version.
5. Reminders before/after, WhatsApp and pay link.
6. Profit report, Excel expenses.
7. Screens for 2 to 6, print pages, phone layout, install icon.
8. Full tests, real-data copy check, browser check.
9. Backup repo.

Release: back up, `prisma migrate deploy` on Neon, backend, frontend, then a new `JWT_SECRET` on Render.
