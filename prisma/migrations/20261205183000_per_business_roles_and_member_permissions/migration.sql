-- AlterTable
ALTER TABLE "Role" ADD COLUMN IF NOT EXISTS "businessId" INTEGER;

-- DropIndex
DROP INDEX IF EXISTS "Role_name_key";
DROP INDEX IF EXISTS "Role_code_key";

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Role_businessId_code_key" ON "Role"("businessId", "code");
CREATE INDEX IF NOT EXISTS "Role_businessId_idx" ON "Role"("businessId");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'Role_businessId_fkey'
    ) THEN
        ALTER TABLE "Role" ADD CONSTRAINT "Role_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "BusinessMemberPermission" (
    "memberId" INTEGER NOT NULL,
    "permissionId" INTEGER NOT NULL,
    "granted" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "BusinessMemberPermission_pkey" PRIMARY KEY ("memberId","permissionId")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BusinessMemberPermission_memberId_idx" ON "BusinessMemberPermission"("memberId");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'BusinessMemberPermission_memberId_fkey'
    ) THEN
        ALTER TABLE "BusinessMemberPermission" ADD CONSTRAINT "BusinessMemberPermission_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "BusinessMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'BusinessMemberPermission_permissionId_fkey'
    ) THEN
        ALTER TABLE "BusinessMemberPermission" ADD CONSTRAINT "BusinessMemberPermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
