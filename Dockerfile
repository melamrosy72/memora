# Memora: local-first image (Phase 8 step 4). Runs on your machine with `docker compose --profile app up`;
# no registry, no server deploy (user, 2026-12-26: no login yet, so it must not be reachable from a network).

# ─── Stage 1: Build ──────────────────────────────────────────────────────────
# npm ci runs `postinstall` (prisma generate → src/generated/prisma), then nest build compiles it into dist/.
FROM node:24-alpine AS build
WORKDIR /app

# tsconfig.json before npm ci: prisma generate (postinstall) picks the import extension of the generated
# client from it. Without it the client imports "./internal/class.ts", which node cannot load from dist/.
COPY package*.json tsconfig.json ./
COPY prisma ./prisma
COPY prisma7.config.ts ./
RUN npm ci

COPY . .
RUN npm run build

# ─── Stage 2: Production dependencies ────────────────────────────────────────
# --omit=optional: @prisma/client lists prisma + typescript as optional peers, so the lockfile marks them
# (and the CLI's Studio, React, embedded Postgres: ~250 MB) "devOptional": --omit=dev alone keeps them.
# The only truly optional runtime packages also dropped: msgpackr-extract (BullMQ's native speed-up, pure-JS
# fallback; its prebuilt binaries target glibc, not Alpine's musl) and pg-cloudflare (Workers only).
# --ignore-scripts: postinstall would call the prisma CLI. The generated client is already compiled into
# dist/ by the build stage.
FROM node:24-alpine AS prod-deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts

# ─── Stage 3: Migrations (one-shot) ──────────────────────────────────────────
# Prisma 7 reads the datasource URL from prisma7.config.ts (TypeScript) and the CLI is a devDependency,
# so migrations get their own small target instead of shipping both in the app image.
FROM node:24-alpine AS migrate
WORKDIR /app
RUN addgroup -g 1001 -S nestjs && adduser -u 1001 -S nestjs -G nestjs
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package*.json ./
COPY prisma ./prisma
COPY prisma7.config.ts ./
USER nestjs
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

# ─── Stage 4: Production ─────────────────────────────────────────────────────
FROM node:24-alpine AS production
WORKDIR /app

RUN apk add --no-cache dumb-init
RUN addgroup -g 1001 -S nestjs && adduser -u 1001 -S nestjs -G nestjs

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package*.json ./
# Chat UI (Phase 9): src/web.ts serves <app>/public, one level above dist/.
COPY public ./public

ENV NODE_ENV=production
USER nestjs

EXPOSE 3000

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/main"]
