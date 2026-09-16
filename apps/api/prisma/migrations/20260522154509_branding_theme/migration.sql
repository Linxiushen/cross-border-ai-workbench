-- CreateTable
CREATE TABLE "tenant_themes" (
    "tenant_id" UUID NOT NULL,
    "brand_name" TEXT NOT NULL,
    "tagline" TEXT,
    "logo_url" TEXT,
    "brand_color" TEXT NOT NULL DEFAULT '#CC785C',
    "brand_color_dark" TEXT,
    "custom_domain" TEXT,
    "default_locale" TEXT NOT NULL DEFAULT 'zh',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_themes_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_themes_custom_domain_key" ON "tenant_themes"("custom_domain");
