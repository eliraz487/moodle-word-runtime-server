import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { classifyFailure, DiagnosticsService, safeStackFrames } from "../diagnostics/diagnostics.service";
import {
  MoodleQuestionSyncService,
  type MoodleWorksheetBatchTarget,
  type SyncMoodleWorksheetBatchInput,
  type SyncMoodleWorksheetBatchItemResult,
} from "./moodle-question-sync.service";
import { WordFlowDraftService } from "./word-flow-draft.service";

export type MoodleWorksheetPublishJobStatus =
  | "failed"
  | "queued"
  | "running"
  | "succeeded";

export type MoodleWorksheetPublishJobSnapshot = {
  completedCount: number;
  createdAt: string;
  durationMs: number | null;
  error: string | null;
  finishedAt: string | null;
  jobId: string;
  results: SyncMoodleWorksheetBatchItemResult[];
  startedAt: string | null;
  status: MoodleWorksheetPublishJobStatus;
  target: MoodleWorksheetBatchTarget | null;
  totalCount: number;
  updatedAt: string;
};

type StoredPublishJob = MoodleWorksheetPublishJobSnapshot & {
  expiresAt: number;
};

const COMPLETED_JOB_TTL_MS = 60 * 60 * 1_000;

@Injectable()
export class MoodleWorksheetPublishJobService {
  private readonly jobs = new Map<string, StoredPublishJob>();
  private readonly logger = new Logger(MoodleWorksheetPublishJobService.name);

  constructor(
    @Inject(MoodleQuestionSyncService)
    private readonly moodleQuestionSyncService: MoodleQuestionSyncService,
    @Inject(WordFlowDraftService)
    private readonly wordFlowDraftService: WordFlowDraftService,
    @Optional() @Inject(DiagnosticsService)
    private readonly diagnostics?: DiagnosticsService,
  ) {}

  create(input: SyncMoodleWorksheetBatchInput): MoodleWorksheetPublishJobSnapshot {
    this.pruneExpiredJobs();
    const now = new Date().toISOString();
    const job: StoredPublishJob = {
      completedCount: 0,
      createdAt: now,
      durationMs: null,
      error: null,
      expiresAt: Number.POSITIVE_INFINITY,
      finishedAt: null,
      jobId: randomUUID(),
      results: [],
      startedAt: null,
      status: "queued",
      target: null,
      totalCount: input.worksheets.length,
      updatedAt: now,
    };
    this.jobs.set(job.jobId, job);

    queueMicrotask(() => {
      void this.run(job.jobId, input);
    });

    return this.toSnapshot(job);
  }

  get(jobId: string): MoodleWorksheetPublishJobSnapshot | null {
    this.pruneExpiredJobs();
    const job = this.jobs.get(jobId.trim());
    return job ? this.toSnapshot(job) : null;
  }

  private async run(jobId: string, input: SyncMoodleWorksheetBatchInput): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return;
    }

    const startedAtMs = Date.now();
    job.startedAt = new Date(startedAtMs).toISOString();
    job.status = "running";
    job.updatedAt = job.startedAt;
    this.logger.log(`publishJob:start jobId=${jobId} worksheets=${job.totalCount}`);

    try {
      const draftIdByClientId = new Map(
        input.worksheets.map((worksheet) => [worksheet.clientId, worksheet.draftId]),
      );
      const result = await this.moodleQuestionSyncService.syncWorksheetBatch(input, {
        onProgress: async ({ completedCount, item }) => {
          const current = this.jobs.get(jobId);
          if (!current) {
            return;
          }
          let storedItem = item;
          if (item.status !== "success") this.diagnostics?.record({ source: "server", code: "upstream_unavailable", operation: "render/publish-jobs/item", requestId: jobId });
          const draftId = draftIdByClientId.get(item.clientId)?.trim();
          if (item.status === "success" && draftId) {
            const createdUrl =
              item.result.worksheetCreatedUrl ?? item.result.worksheetSettingsUrl;
            const createdName = item.result.worksheetCreatedName ?? null;
            try {
              await this.wordFlowDraftService.recordPublication(draftId, {
                cmid: item.result.cmid,
                createdName,
                createdUrl,
                targetCreateUrl: input.targetCreateUrl,
              });
            } catch (error) {
              this.diagnostics?.record({ source: "server", code: "storage_error", operation: "render/publish-jobs/publication-record", requestId: jobId });
              const message = error instanceof Error ? error.message : "unknown draft error";
              storedItem = {
                ...item,
                warning: `דף העבודה נוצר, אך שמירת רישום הפרסום נכשלה: ${message}`,
              };
            }
          }
          current.completedCount = completedCount;
          current.results = [...current.results, storedItem];
          current.updatedAt = new Date().toISOString();
        },
      });
      const current = this.jobs.get(jobId);
      if (!current) {
        return;
      }
      current.completedCount = result.results.length;
      if (current.results.length !== result.results.length) {
        current.results = [...result.results];
      }
      current.status = "succeeded";
      current.target = result.target;
      const finishedAtMs = Date.now();
      current.durationMs = finishedAtMs - startedAtMs;
      current.finishedAt = new Date(finishedAtMs).toISOString();
      current.updatedAt = current.finishedAt;
      current.expiresAt = Date.now() + COMPLETED_JOB_TTL_MS;
      this.logger.log(
        `publishJob:done jobId=${jobId} worksheets=${current.completedCount} durationMs=${current.durationMs}`,
      );
    } catch (error) {
      const current = this.jobs.get(jobId);
      if (!current) {
        return;
      }
      current.error = error instanceof Error ? error.message : "Moodle transfer failed.";
      current.status = "failed";
      const finishedAtMs = Date.now();
      current.durationMs = finishedAtMs - startedAtMs;
      current.finishedAt = new Date(finishedAtMs).toISOString();
      current.updatedAt = current.finishedAt;
      current.expiresAt = Date.now() + COMPLETED_JOB_TTL_MS;
      this.diagnostics?.record({ source: "server", code: classifyFailure(error, 500), operation: "render/publish-jobs", requestId: jobId, durationMs: current.durationMs, frames: safeStackFrames(error) });
      this.logger.error(`publishJob:failed jobId=${jobId}`);
    }
  }

  private pruneExpiredJobs(): void {
    const now = Date.now();
    for (const [jobId, job] of this.jobs) {
      if (job.expiresAt <= now) {
        this.jobs.delete(jobId);
      }
    }
  }

  private toSnapshot(job: StoredPublishJob): MoodleWorksheetPublishJobSnapshot {
    return {
      completedCount: job.completedCount,
      createdAt: job.createdAt,
      durationMs: job.durationMs,
      error: job.error,
      finishedAt: job.finishedAt,
      jobId: job.jobId,
      results: [...job.results],
      startedAt: job.startedAt,
      status: job.status,
      target: job.target ? { ...job.target } : null,
      totalCount: job.totalCount,
      updatedAt: job.updatedAt,
    };
  }
}
