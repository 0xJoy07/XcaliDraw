-- Initial PostgreSQL schema. Existing MongoDB IDs are imported unchanged.
BEGIN;
CREATE TYPE "AuthProvider" AS ENUM ('local', 'google', 'github');

CREATE TYPE "CanvasRole" AS ENUM ('viewer', 'editor');

CREATE TABLE "User" (
    "id" VARCHAR(24) NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT,
    "name" TEXT,
    "avatarUrl" TEXT,
    "authProvider" "AuthProvider" NOT NULL DEFAULT 'local',
    "providerId" TEXT,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Canvas" (
    "id" VARCHAR(24) NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "userId" VARCHAR(24) NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Untitled sketch',
    "elements" JSONB NOT NULL DEFAULT '[]',
    "appState" JSONB NOT NULL DEFAULT '{}',
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "publicRole" "CanvasRole",
    "shareToken" TEXT,
    CONSTRAINT "Canvas_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CanvasCollaborator" (
    "id" VARCHAR(24) NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "canvasId" VARCHAR(24) NOT NULL,
    "userId" VARCHAR(24) NOT NULL,
    "role" "CanvasRole" NOT NULL DEFAULT 'viewer',
    CONSTRAINT "CanvasCollaborator_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RefreshToken" (
    "id" VARCHAR(24) NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "user" VARCHAR(24) NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "replacedByTokenHash" TEXT,
    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PasswordResetToken" (
    "id" VARCHAR(24) NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "user" VARCHAR(24) NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "used" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BlacklistedToken" (
    "id" VARCHAR(24) NOT NULL DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 24),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tokenHash" TEXT NOT NULL,
    CONSTRAINT "BlacklistedToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_email_key" ON "User" ("email");
CREATE INDEX "User_authProvider_providerId_idx" ON "User" ("authProvider", "providerId");
CREATE UNIQUE INDEX "Canvas_shareToken_key" ON "Canvas" ("shareToken");
CREATE INDEX "Canvas_userId_updatedAt_idx" ON "Canvas" ("userId", "updatedAt" DESC);
CREATE UNIQUE INDEX "CanvasCollaborator_canvasId_userId_key" ON "CanvasCollaborator" ("canvasId", "userId");
CREATE INDEX "CanvasCollaborator_userId_idx" ON "CanvasCollaborator" ("userId");
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken" ("tokenHash");
CREATE INDEX "RefreshToken_user_idx" ON "RefreshToken" ("user");
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken" ("expiresAt");
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken" ("tokenHash");
CREATE INDEX "PasswordResetToken_user_idx" ON "PasswordResetToken" ("user");
CREATE INDEX "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken" ("expiresAt");
CREATE UNIQUE INDEX "BlacklistedToken_tokenHash_key" ON "BlacklistedToken" ("tokenHash");
CREATE INDEX "BlacklistedToken_createdAt_idx" ON "BlacklistedToken" ("createdAt");
ALTER TABLE "Canvas" ADD CONSTRAINT "Canvas_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CanvasCollaborator" ADD CONSTRAINT "CanvasCollaborator_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CanvasCollaborator" ADD CONSTRAINT "CanvasCollaborator_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_user_fkey" FOREIGN KEY ("user") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_user_fkey" FOREIGN KEY ("user") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
