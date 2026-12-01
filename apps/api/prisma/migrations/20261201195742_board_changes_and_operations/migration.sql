-- CreateTable
CREATE TABLE "BoardChange" (
    "id" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "entityId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppliedOperation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "opId" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "status" INTEGER NOT NULL,
    "responseBody" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppliedOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardChange_boardId_version_key" ON "BoardChange"("boardId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AppliedOperation_userId_opId_key" ON "AppliedOperation"("userId", "opId");

-- AddForeignKey
ALTER TABLE "BoardChange" ADD CONSTRAINT "BoardChange_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppliedOperation" ADD CONSTRAINT "AppliedOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
