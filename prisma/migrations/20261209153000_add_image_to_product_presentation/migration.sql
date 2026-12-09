ALTER TABLE "ProductPresentation"
  ADD COLUMN IF NOT EXISTS "imageUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "imagePublicId" TEXT;
