-- AlterTable
ALTER TABLE "User" ADD COLUMN "storeProfileEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "storePhone" TEXT;
ALTER TABLE "User" ADD COLUMN "storeAddress" TEXT;
ALTER TABLE "User" ADD COLUMN "storeInstagram" TEXT;
ALTER TABLE "User" ADD COLUMN "storeTelegram" TEXT;
ALTER TABLE "User" ADD COLUMN "storeBale" TEXT;
ALTER TABLE "User" ADD COLUMN "storeEitaa" TEXT;
ALTER TABLE "User" ADD COLUMN "storeWebsite" TEXT;
