-- CreateEnum
CREATE TYPE "AffiliateStatus" AS ENUM ('active', 'paused', 'banned');

-- CreateEnum
CREATE TYPE "CommissionStatus" AS ENUM ('pending', 'approved', 'paid', 'reversed');

-- CreateTable
CREATE TABLE "affiliates" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "referral_code" TEXT NOT NULL,
    "first_order_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.30,
    "recurring_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.10,
    "attribution_days" INTEGER NOT NULL DEFAULT 7,
    "status" "AffiliateStatus" NOT NULL DEFAULT 'active',
    "payout_email" TEXT,
    "total_earned_cents" INTEGER NOT NULL DEFAULT 0,
    "total_paid_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "affiliates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "affiliate_referrals" (
    "id" UUID NOT NULL,
    "affiliate_id" UUID NOT NULL,
    "referred_user_id" UUID,
    "visitor_id" TEXT NOT NULL,
    "landing_path" TEXT,
    "attributed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "converted_at" TIMESTAMP(3),

    CONSTRAINT "affiliate_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commissions" (
    "id" UUID NOT NULL,
    "affiliate_id" UUID NOT NULL,
    "payment_order_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "is_first_order" BOOLEAN NOT NULL,
    "status" "CommissionStatus" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),

    CONSTRAINT "commissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "affiliates_user_id_key" ON "affiliates"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "affiliates_referral_code_key" ON "affiliates"("referral_code");

-- CreateIndex
CREATE INDEX "affiliate_referrals_affiliate_id_attributed_at_idx" ON "affiliate_referrals"("affiliate_id", "attributed_at" DESC);

-- CreateIndex
CREATE INDEX "affiliate_referrals_visitor_id_idx" ON "affiliate_referrals"("visitor_id");

-- CreateIndex
CREATE INDEX "commissions_affiliate_id_created_at_idx" ON "commissions"("affiliate_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "commissions_status_created_at_idx" ON "commissions"("status", "created_at");

-- AddForeignKey
ALTER TABLE "affiliate_referrals" ADD CONSTRAINT "affiliate_referrals_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_affiliate_id_fkey" FOREIGN KEY ("affiliate_id") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
