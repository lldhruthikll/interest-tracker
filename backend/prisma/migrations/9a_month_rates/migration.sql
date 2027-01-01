-- Named 9a, not 10: Prisma runs the folders in text order, and 10 would come before 9. Next: 9b, 9c...
-- Each month remembers the monthly interest it was billed at (paise), so its price can always be worked out again.
ALTER TABLE "InterestRecord" ADD COLUMN "rates" JSONB;
-- Unpaid months a start date edit dropped, with the interest they were billed at, in case the date is put back.
ALTER TABLE "Loan" ADD COLUMN "droppedMonths" JSONB;
-- Months so far were always billed as a whole month.
UPDATE "InterestRecord" r SET "rates" = jsonb_build_array(((r."amount" + r."waived") * 100)::bigint)
  WHERE NOT EXISTS (SELECT 1 FROM "PrincipalRepayment" p WHERE p."loanId" = r."loanId");
