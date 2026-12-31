# Expenses and total collected: Design

Date: 2026-12-31
Status: approved from the clickable preview

## Why

See the total collected to date beside "Received this month", and track what is spent on a category (example: ₹5,000 for a parking repair).

## What

- Category page and Overview: two new cards after Received, **Total collected** ("… after expenses") and **Expenses** ("… this month").
- Category page: **+ Add expense** (amount, date, spent on, optional place) and an Expenses list with Edit and Delete.

## Rules

1. Total collected is all time, from payments recorded in the app, and uses the same rule as Received: advances held and unused credit do not count.
2. Expenses never reduce Received or Total collected; only the "after expenses" note subtracts them.
3. The place filter shows only that place's expenses. With no filter, archived places' history stays in the totals.
4. The Overview leaves out archived categories, as it already does for Received.
5. A category or place with expenses cannot be deleted, only archived.

6. Lending gets the same cards and expense list. It is not a category row, so its expenses are stored with no category (migration `8_lending_expenses`).

## Approaches

- **Own `Expense` table (chosen):** simple and owner-scoped, with no effect on payment allocation.
- Negative payments: rejected, they would disturb the oldest-month-first allocation and Received.
- A notes field on the category: rejected, it cannot be summed or dated.

## Not in this round

Bill photos, expenses in the Excel exports.

## Release

Migrations `7_expenses` and `8_lending_expenses` (loosens one column). Run `prisma migrate deploy` on Neon before deploying the backend, then the frontend.
