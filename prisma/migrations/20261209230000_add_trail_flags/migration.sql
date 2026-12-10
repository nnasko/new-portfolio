-- CreateTable
CREATE TABLE "TrailFlag" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hidden" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "TrailFlag_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TrailFlag_createdAt_idx" ON "TrailFlag"("createdAt");
