# Memora

Local-first personal AI memory agent. NestJS 12 + PostgreSQL 18 (pgvector) + Prisma 7.

- Product and design: [`specs/`](specs/) (decisions in [`specs/decisions/`](specs/decisions/))
- Task board: [`BOARD.md`](BOARD.md) · Status and decision log: [`PROGRESS.md`](PROGRESS.md)

## Run locally

```bash
cp .env.example .env              # then set MEMORA_USER_ID (command is in the file)
npm install                       # also generates the Prisma client
docker compose up -d --wait       # Postgres on 127.0.0.1:5432
npm run db:migrate
npm run start:dev                 # http://localhost:3000/health
```

## Test

```bash
npm test            # unit tests
npm run test:e2e    # needs the database running
npm run lint
```
