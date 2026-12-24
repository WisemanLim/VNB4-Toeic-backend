import type { PrismaClient } from "@prisma/client";
import type IORedis from "ioredis";
import type { TtsJobData } from "./tts.job";

const TTL_SECONDS = 7 * 24 * 3600;

/**
 * Keeps the Job row of a TTS batch in step with its queue jobs. Finished jobs are
 * collected in Redis sets, so a job that is processed twice still counts once.
 */
export class BatchTracker {
  constructor(
    private readonly prisma: Pick<PrismaClient, "job">,
    private readonly redis: Pick<IORedis, "multi">,
  ) {}

  async started({ jobId }: TtsJobData) {
    if (!jobId) return;
    await this.prisma.job.updateMany({
      where: { id: jobId, status: "queued" },
      data: { status: "running", startedAt: new Date() },
    });
  }

  /** Call once a queue job is over for good: succeeded, or failed without attempts left. */
  async finished(queueJobId: string, { jobId, batchSize }: TtsJobData, error?: string) {
    if (!jobId || !batchSize) return;
    const done = `tts:batch:${jobId}:done`;
    const failed = `tts:batch:${jobId}:failed`;
    const tx = this.redis.multi().sadd(done, queueJobId).expire(done, TTL_SECONDS);
    if (error) tx.sadd(failed, queueJobId).expire(failed, TTL_SECONDS);
    const replies = await tx.scard(done).scard(failed).exec();
    if (!replies) return;
    const [doneCount, failedCount] = replies.slice(-2).map(([, n]) => Number(n));

    const over = doneCount >= batchSize;
    if (!over && !error) return;
    await this.prisma.job.updateMany({
      where: { id: jobId },
      data: {
        ...(error ? { error } : {}),
        ...(over
          ? {
              status: failedCount ? ("failed" as const) : ("succeeded" as const),
              result: { total: batchSize, failed: failedCount },
              endedAt: new Date(),
            }
          : {}),
      },
    });
  }
}
