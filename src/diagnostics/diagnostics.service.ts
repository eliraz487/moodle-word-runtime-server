import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { access, appendFile, mkdir, readFile, rename, stat, statfs, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";

export const INCIDENT_CODES = [
  "server_error", "request_rejected", "upstream_auth", "upstream_unavailable",
  "timeout", "storage_error", "slow_request", "client_error", "asset_error",
  "network_error", "http_error", "resource_warning", "resource_recovered",
] as const;
export type IncidentCode = typeof INCIDENT_CODES[number];
export type Incident = {
  id: string; timestamp: string; source: "server" | "browser" | "monitor";
  code: IncidentCode; operation: string; requestId?: string; status?: number;
  durationMs?: number; release: string; resolved?: boolean;
  frames?: string[];
};
type StoredEntry = Incident | { resolvedId: string; timestamp: string };
const OPERATION_SEGMENTS = new Set((
  "api render renderSplitScreen word-flow drafts query approve unapprove publication parsed-lesson parsed-folder folder-index " +
  "google-drive-source lesson dataset datasets units lessons tasks template-settings template-profiles duplicate reset preview " +
  "google-fonts moodle-worksheet publish-jobs item publication-record moodle-teacher-guide book-publish moodle-studenthood ensure " +
  "create-from-template moodle-page-content moodle-label-content moodle-topic create content-pages questions settings worksheet-template " +
  "templates system resources process uncaught health ready diagnostics selection validation comparison document source library home"
).split(" "));

// Only operation names are retained: never URLs, query strings, documents, or request bodies.
export function safeOperation(value: unknown): string {
  const pathname = String(value ?? "").split(/[?#]/u)[0];
  return pathname.split("/").filter(Boolean).slice(0, 5)
    .map(part => OPERATION_SEGMENTS.has(part) ? part : ":id").join("/").slice(0, 160);
}

export function classifyFailure(error: unknown, status: number): IncidentCode {
  const message = error instanceof Error ? error.message : "";
  if (/ENOSPC|EROFS|EACCES|disk full/iu.test(message)) return "storage_error";
  if (/timeout|timed out|ETIMEDOUT/iu.test(message)) return "timeout";
  if (/\b(401|403)\b|permission|login|unauthoriz/iu.test(message)) return "upstream_auth";
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed|\b(502|503|504)\b/iu.test(message)) return "upstream_unavailable";
  return status >= 500 ? "server_error" : "request_rejected";
}

export function safeStackFrames(error: unknown): string[] {
  if (!(error instanceof Error)) return [];
  return (error.stack ?? "").split("\n").slice(1).flatMap(line => {
    const match = line.match(/[\\/]src[\\/]([a-zA-Z0-9_./\\-]+:\d+:\d+)/u);
    return match ? [`src/${match[1].replace(/\\/gu, "/")}`] : [];
  }).slice(0, 6);
}

@Injectable()
export class DiagnosticsService implements OnModuleInit, OnModuleDestroy {
  readonly release = String(process.env.APP_RELEASE ?? "development").replace(/[^a-zA-Z0-9._-]/gu, "").slice(0, 100);
  readonly directory = path.resolve(process.env.DIAGNOSTICS_DIR ?? "output/diagnostics");
  private readonly file = path.join(this.directory, "incidents.jsonl");
  private incidents: Incident[] = [];
  private writes = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private requests: Array<{ at: number; status: number; durationMs: number }> = [];
  private lastResourceState?: string;
  private persistenceAvailable = true;

  async onModuleInit(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const file of [`${this.file}.2`, `${this.file}.1`, this.file]) {
      try {
        if ((await stat(file)).size > 6 * 1024 * 1024) continue;
        for (const line of (await readFile(file, "utf8")).split("\n")) {
          if (!line) continue;
          try {
            const entry = JSON.parse(line) as StoredEntry;
            if ("resolvedId" in entry) {
              const incident = this.incidents.find(i => i.id === entry.resolvedId);
              if (incident) incident.resolved = true;
            } else if (INCIDENT_CODES.includes(entry.code) && /^[a-f0-9-]{36}$/u.test(entry.id)) {
              this.incidents.push(entry);
              this.incidents = this.incidents.slice(-500);
            }
          } catch { /* Ignore a partial last line after a process interruption. */ }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.persistenceAvailable = false;
      }
    }
    this.timer = setInterval(() => { void this.checkResources(); }, 60_000);
    this.timer.unref();
    void this.checkResources();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.writes;
  }

  record(input: Omit<Incident, "id" | "timestamp" | "release">): Incident {
    const incident: Incident = {
      id: randomUUID(), timestamp: new Date().toISOString(), release: this.release,
      source: input.source, code: input.code, operation: safeOperation(input.operation),
      ...(input.requestId && /^(?:[a-f0-9]{32}|[a-f0-9-]{36})$/iu.test(input.requestId) ? { requestId: input.requestId } : {}),
      ...(Number.isFinite(input.status) ? { status: input.status } : {}),
      ...(Number.isFinite(input.durationMs) ? { durationMs: Math.round(input.durationMs!) } : {}),
      ...(input.frames?.length ? { frames: input.frames.filter(f => /^src\/[a-zA-Z0-9_./-]+:\d+:\d+$/u.test(f)).slice(0, 6) } : {}),
    };
    this.incidents.push(incident);
    this.incidents = this.incidents.slice(-500);
    this.persist(incident);
    console.warn(JSON.stringify({ event: "incident", ...incident }));
    return incident;
  }

  observe(status: number, durationMs: number): void {
    this.requests.push({ at: Date.now(), status, durationMs });
    this.requests = this.requests.filter(r => r.at > Date.now() - 3_600_000).slice(-2000);
  }

  recent(): Incident[] { return [...this.incidents].reverse().map(i => ({ ...i })); }

  resolve(id: string): boolean {
    const incident = this.incidents.find(i => i.id === id);
    if (!incident) return false;
    if (!incident.resolved) {
      incident.resolved = true;
      this.persist({ resolvedId: id, timestamp: new Date().toISOString() });
    }
    return true;
  }

  async snapshot() {
    let disk: { totalBytes: number; availableBytes: number; usedPercent: number } | null = null;
    let writable = false;
    try {
      const result = await statfs(this.directory);
      disk = { totalBytes: result.blocks * result.bsize, availableBytes: result.bavail * result.bsize,
        usedPercent: Math.round((1 - result.bavail / Math.max(1, result.blocks)) * 100) };
      await access(this.directory, constants.W_OK);
      writable = true;
    } catch { /* Report unavailable storage without exposing filesystem paths. */ }
    const warnings: string[] = [];
    let host: { checkedAt: string; status: string; diskUsedPercent: number; serverReady: boolean; clientReady: boolean } | null = null;
    try {
      const value = JSON.parse(await readFile(path.join(this.directory, "host.json"), "utf8"));
      if (typeof value.checkedAt === "string" && typeof value.serverReady === "boolean" && typeof value.clientReady === "boolean") {
        host = { checkedAt: value.checkedAt, status: ["ok", "warning", "error"].includes(value.status) ? value.status : "error",
          diskUsedPercent: Number(value.diskUsedPercent), serverReady: value.serverReady, clientReady: value.clientReady };
        if (Date.now() - Date.parse(host.checkedAt) > 180_000) warnings.push("host_monitor_stale");
        else if (!host.serverReady || !host.clientReady) warnings.push("host_health_failed");
      }
    } catch { /* Host monitor is optional in development. */ }
    if (!writable || !this.persistenceAvailable) warnings.push("storage_unavailable");
    if (disk && disk.usedPercent >= 90) warnings.push("disk_space_low");
    const ready = writable && this.persistenceAvailable && (!disk || disk.availableBytes >= 128 * 1024 * 1024);
    const requests = this.requests.filter(r => r.at > Date.now() - 3_600_000);
    const durations = requests.map(r => r.durationMs).sort((a, b) => a - b);
    return {
      status: !ready ? "error" : warnings.length ? "warning" : "ok", ready,
      checkedAt: new Date().toISOString(), release: this.release, uptimeSeconds: Math.round(process.uptime()),
      memory: { rssBytes: process.memoryUsage().rss, hostAvailableBytes: os.freemem(), hostTotalBytes: os.totalmem() },
      disk, host, warnings, persistenceAvailable: this.persistenceAvailable,
      requests: { window: "last-hour-up-to-2000", total: requests.length, failed: requests.filter(r => r.status >= 400).length,
        p95Ms: durations.length ? Math.round(durations[Math.min(durations.length - 1, Math.ceil(durations.length * .95) - 1)]) : 0 },
      unresolved: this.incidents.filter(i => !i.resolved).length,
    };
  }

  private async checkResources(): Promise<void> {
    const snapshot = await this.snapshot();
    if (snapshot.status !== this.lastResourceState) {
      if (snapshot.status !== "ok" || this.lastResourceState) {
        this.record({ source: "monitor", code: snapshot.status === "ok" ? "resource_recovered" : "resource_warning", operation: "system/resources" });
      }
      this.lastResourceState = snapshot.status;
    }
  }

  private persist(entry: StoredEntry): void {
    this.writes = this.writes.then(async () => {
      if ((await stat(this.file).catch(() => null))?.size! >= 5 * 1024 * 1024) {
        await unlink(`${this.file}.2`).catch(error => { if (error.code !== "ENOENT") throw error; });
        await rename(`${this.file}.1`, `${this.file}.2`).catch(error => { if (error.code !== "ENOENT") throw error; });
        await rename(this.file, `${this.file}.1`);
      }
      await appendFile(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      this.persistenceAvailable = true;
    }).catch(() => {
      this.persistenceAvailable = false;
      console.error(JSON.stringify({ event: "diagnostics_storage_unavailable" }));
    });
  }
}
