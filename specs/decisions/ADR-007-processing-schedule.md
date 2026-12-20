# ADR-007 — Daily Batch Scheduled with a BullMQ Job Scheduler

**Status:** Accepted
**Date:** 2026-12-20

## Context

The memory batch (ADR-004) runs once a day, plus a manual trigger for development. Memora runs on the user's laptop, which is often asleep or off at a fixed time. The watermark makes a late or repeated run safe; the open questions were what happens to a missed run, and how scheduled and manual runs avoid overlapping.

## Options

| | `@nestjs/schedule` (in-process cron) | BullMQ job scheduler | OS scheduler → `POST /processing/run` |
|---|---|---|---|
| New infra | 1 package | Redis container + `@nestjs/bullmq`, `bullmq`, `ioredis` | none in code, per-machine setup |
| Missed run | lost unless a startup catch-up with a stored `lastRunAt` | pending job stays in Redis, runs once when the worker starts | OS-dependent; fails if the app is down |
| Overlap with a manual run | in-process guard | one worker, concurrency 1 | in-process guard |
| Job history | logs only | last 50 completed / failed jobs in Redis | none |

## Decision

**BullMQ job scheduler** (chosen by the user; the assistant had recommended `@nestjs/schedule` + startup catch-up).

1. `upsertJobScheduler('daily-processing', { pattern: PROCESSING_CRON, tz: <machine tz> })` on every boot (idempotent). Default `0 3 * * *`; `off` removes the schedule.
2. The manual `POST /processing/run` adds a job to the **same queue** and waits for its result, so both kinds of run go through one worker with concurrency 1 and never overlap.
3. `attempts: 1`. A failed conversation is retried by the next run (decision C, 2026-12-18); a BullMQ retry would spend the daily request cap again.
4. Redis runs with AOF and `maxmemory-policy noeviction` (BullMQ production guidance), on a named volume, so the pending job survives restarts.

Verified against real Redis (2026-12-20): with no worker running, a scheduler keeps exactly one delayed job; when a worker starts after several missed iterations, the job runs once and the next follows the normal cron. Missed days collapse into one run.

## Consequences

- Redis becomes required local infra (in `compose.yaml`). If it is down, the app still boots; the schedule is applied once Redis is reachable, and manual runs wait.
- A crash mid-run leaves a stalled job that BullMQ re-runs once; the watermark skips what was committed.
- e2e tests use their own key prefix (`BULLMQ_PREFIX=memora-test`) and `PROCESSING_CRON=off`, so a running dev worker never takes test jobs and no scheduled job fires during tests.
- The job carries no user id: the worker processes `CurrentUserService`'s user (single-user MVP).
