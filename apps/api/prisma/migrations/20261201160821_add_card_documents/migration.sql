-- CreateTable
CREATE TABLE "CardDocument" (
    "cardId" UUID NOT NULL,
    "state" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardDocument_pkey" PRIMARY KEY ("cardId")
);

-- AddForeignKey
ALTER TABLE "CardDocument" ADD CONSTRAINT "CardDocument_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE CASCADE ON UPDATE CASCADE;
