-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "smsReceipts" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "smsReminders" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lendingSmsReceipts" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "lendingSmsReminders" BOOLEAN NOT NULL DEFAULT true;
