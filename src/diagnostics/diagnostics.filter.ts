import { ArgumentsHost, Catch, HttpException } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import type { Request, Response } from "express";
import { classifyFailure, DiagnosticsService, safeStackFrames } from "./diagnostics.service";

@Catch()
export class DiagnosticsFilter extends BaseExceptionFilter {
  constructor(private readonly diagnostics: DiagnosticsService) { super(); }
  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    const response = host.switchToHttp().getResponse<Response>();
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (!request.path.startsWith("/diagnostics") && (status >= 500 || /^(\/render|\/word-|\/google-drive|\/template)/u.test(request.path))) {
      const incident = this.diagnostics.record({ source: "server", code: classifyFailure(exception, status),
        operation: request.path, requestId: response.getHeader("X-Request-Id") as string, status, frames: safeStackFrames(exception) });
      response.setHeader("X-Incident-Id", incident.id);
    }
    // Match Nest's public response shape, but never log exception messages that may contain source content or credentials.
    const payload = exception instanceof HttpException ? exception.getResponse() : { statusCode: 500, message: "Internal server error" };
    if (!response.headersSent) response.status(status).json(typeof payload === "string" ? { statusCode: status, message: payload } : payload);
  }
}
