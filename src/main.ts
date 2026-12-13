import "dotenv/config";
import "reflect-metadata";
import { randomUUID, timingSafeEqual } from "node:crypto";
import express from "express";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { DiagnosticsService } from "./diagnostics/diagnostics.service";
import { DiagnosticsFilter } from "./diagnostics/diagnostics.filter";

function parseAllowedOrigins(): string[] {
  return String(process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/u, ""))
    .filter(Boolean);
}

function securelyMatches(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  return actualBuffer.length === expectedBuffer.length
    && timingSafeEqual(actualBuffer, expectedBuffer);
}

export async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const allowedOrigins = parseAllowedOrigins();
  const cloudApiKey = String(process.env.WORD_AUTOMATION_API_KEY ?? "").trim();
  const diagnostics = app.get(DiagnosticsService);
  process.on("uncaughtExceptionMonitor", () => {
    diagnostics.record({ source: "server", code: "server_error", operation: "system/process/uncaught" });
  });
  app.useGlobalFilters(new DiagnosticsFilter(diagnostics));
  app.enableShutdownHooks();

  app.enableCors({
    origin: allowedOrigins.length === 0 ? true : allowedOrigins,
    exposedHeaders: ["X-Request-Id", "X-Incident-Id"],
  });

  app.use((request: express.Request, response: express.Response, next: express.NextFunction) => {
    const started = performance.now();
    const supplied = request.header("x-request-id") ?? "";
    const requestId = /^(?:[a-f0-9]{32}|[a-f0-9-]{36})$/iu.test(supplied) ? supplied : randomUUID();
    response.setHeader("X-Request-Id", requestId);
    response.on("finish", () => {
      if (["/health", "/ready"].includes(request.path) || request.path.startsWith("/diagnostics")) return;
      const durationMs = performance.now() - started;
      diagnostics.observe(response.statusCode, durationMs);
      if (durationMs >= 15_000 && response.statusCode < 400) diagnostics.record({ source: "server", code: "slow_request", operation: request.path, requestId, durationMs });
    });
    next();
  });

  app.use((request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (!cloudApiKey || request.method === "OPTIONS" || ["/health", "/ready"].includes(request.path)) {
      next();
      return;
    }

    const suppliedKey = String(request.header("x-word-automation-key") ?? "");
    if (!suppliedKey || !securelyMatches(suppliedKey, cloudApiKey)) {
      response.status(401).json({ message: "Unauthorized cloud API request" });
      return;
    }

    next();
  });

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));

  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);

  const logger = new Logger("Bootstrap");
  logger.log(`Server running on port ${port}`);
}

void bootstrap().catch(() => {
  console.error(JSON.stringify({ event: "bootstrap_failed" }));
  process.exitCode = 1;
});
