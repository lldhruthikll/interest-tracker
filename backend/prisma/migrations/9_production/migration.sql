-- AlterTable
ALTER TABLE "InterestRecord" ADD COLUMN     "waived" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Loan" ADD COLUMN     "closedOn" DATE;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "remindAfterDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "remindBeforeDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tokenVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "upiId" TEXT,
ADD COLUMN     "upiName" TEXT;

-- CreateTable
CREATE TABLE "PrincipalRepayment" (
    "id" SERIAL NOT NULL,
    "ownerId" INTEGER NOT NULL,
    "loanId" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "writtenOff" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "date" DATE NOT NULL,
    "interestBefore" DECIMAL(12,2) NOT NULL,
    "interestAfter" DECIMAL(12,2) NOT NULL,
    "settlement" BOOLEAN NOT NULL DEFAULT false,
    "monthsBefore" JSONB,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrincipalRepayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChangeLog" (
    "id" SERIAL NOT NULL,
    "ownerId" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" INTEGER,
    "title" TEXT NOT NULL,
    "changes" JSONB,
    "snapshot" JSONB,
    "restoredAt" TIMESTAMP(3),

    CONSTRAINT "ChangeLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PrincipalRepayment_ownerId_idx" ON "PrincipalRepayment"("ownerId");

-- CreateIndex
CREATE INDEX "PrincipalRepayment_loanId_idx" ON "PrincipalRepayment"("loanId");

-- CreateIndex
CREATE INDEX "ChangeLog_ownerId_at_idx" ON "ChangeLog"("ownerId", "at");

-- AddForeignKey
ALTER TABLE "PrincipalRepayment" ADD CONSTRAINT "PrincipalRepayment_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrincipalRepayment" ADD CONSTRAINT "PrincipalRepayment_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "Loan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeLog" ADD CONSTRAINT "ChangeLog_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

