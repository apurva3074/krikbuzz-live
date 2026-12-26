-- Module 05 integration: persistent team and player names.
--
-- Additive only:
--   1. New "Team" and "Player" tables. Player ids are the ids the simulator
--      already writes into "Ball" and "MatchState" (e.g. 'team1-p07'). Those
--      columns stay plain TEXT without a foreign key, so stored ball history
--      never depends on these rows and no existing row changes.
--   2. "Match" gains nullable "team1Id" / "team2Id" (team 1 bats in odd
--      innings, team 2 in even innings, as createDemoRoster does).
--   3. The two demo teams and their 11 players each are seeded here, and an
--      existing demo match is linked to them. The names are fictional.

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "team1Id" TEXT,
ADD COLUMN     "team2Id" TEXT;

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Player" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Player_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Player_teamId_slot_key" ON "Player"("teamId", "slot");

-- AddForeignKey
ALTER TABLE "Player" ADD CONSTRAINT "Player_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_team1Id_fkey" FOREIGN KEY ("team1Id") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_team2Id_fkey" FOREIGN KEY ("team2Id") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written constraints (Prisma cannot model them)
-- ---------------------------------------------------------------------------

ALTER TABLE "Team"
  ADD CONSTRAINT "Team_name_not_blank" CHECK (btrim("name") <> '' AND btrim("shortName") <> '');

ALTER TABLE "Player"
  ADD CONSTRAINT "Player_name_not_blank" CHECK (btrim("name") <> ''),
  ADD CONSTRAINT "Player_slot_range" CHECK ("slot" BETWEEN 1 AND 11);

ALTER TABLE "Match"
  ADD CONSTRAINT "Match_teams_distinct" CHECK ("team1Id" IS NULL OR "team2Id" IS NULL OR "team1Id" <> "team2Id");

-- ---------------------------------------------------------------------------
-- Demo data
-- ---------------------------------------------------------------------------

INSERT INTO "Team" ("id", "name", "shortName") VALUES
  ('team1', 'Coastal Comets', 'COM'),
  ('team2', 'Highland Hawks', 'HAW');

INSERT INTO "Player" ("id", "name", "teamId", "slot") VALUES
  ('team1-p01', 'Arjun Mehta',      'team1', 1),
  ('team1-p02', 'Daniel Brooks',    'team1', 2),
  ('team1-p03', 'Kabir Sethi',      'team1', 3),
  ('team1-p04', 'Liam Carter',      'team1', 4),
  ('team1-p05', 'Rahul Deshpande',  'team1', 5),
  ('team1-p06', 'Oliver Grant',     'team1', 6),
  ('team1-p07', 'Vikram Nair',      'team1', 7),
  ('team1-p08', 'Samuel Price',     'team1', 8),
  ('team1-p09', 'Imran Qureshi',    'team1', 9),
  ('team1-p10', 'Ethan Walsh',      'team1', 10),
  ('team1-p11', 'Nikhil Joshi',     'team1', 11),
  ('team2-p01', 'Aditya Rao',       'team2', 1),
  ('team2-p02', 'James Fletcher',   'team2', 2),
  ('team2-p03', 'Farhan Ali',       'team2', 3),
  ('team2-p04', 'Noah Bennett',     'team2', 4),
  ('team2-p05', 'Siddharth Iyer',   'team2', 5),
  ('team2-p06', 'Lucas Hayes',      'team2', 6),
  ('team2-p07', 'Karan Malhotra',   'team2', 7),
  ('team2-p08', 'Thomas Reid',      'team2', 8),
  ('team2-p09', 'Yusuf Khan',       'team2', 9),
  ('team2-p10', 'Harry Collins',    'team2', 10),
  ('team2-p11', 'Pranav Shetty',    'team2', 11);

-- An existing demo match (created by the simulator before this migration).
UPDATE "Match" SET "team1Id" = 'team1', "team2Id" = 'team2'
WHERE "id" = 'demo' AND "team1Id" IS NULL AND "team2Id" IS NULL;
