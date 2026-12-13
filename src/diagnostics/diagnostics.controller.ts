import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { DiagnosticsService, type IncidentCode } from "./diagnostics.service";

@Controller()
export class DiagnosticsController {
  private windowStart = Date.now();
  private reports = 0;
  constructor(@Inject(DiagnosticsService) private readonly diagnostics: DiagnosticsService) {}

  @Get("ready")
  async ready(@Res() response: Response) {
    const result = await this.diagnostics.snapshot();
    response.setHeader("Cache-Control", "no-store");
    response.status(result.ready ? 200 : 503).json({ status: result.ready ? "ok" : "unavailable", release: result.release });
  }

  @Get("diagnostics")
  async summary(@Res() response: Response) {
    response.setHeader("Cache-Control", "no-store");
    response.json({ system: await this.diagnostics.snapshot(), incidents: this.diagnostics.recent() });
  }

  @Post("diagnostics/client-events")
  clientEvent(@Body() body: unknown) {
    if (!body || typeof body !== "object") throw new BadRequestException("Invalid diagnostic event");
    const input = body as Record<string, unknown>;
    const allowed = ["client_error", "asset_error", "network_error", "http_error"];
    if (!allowed.includes(String(input.code)) || typeof input.operation !== "string" || input.operation.length > 200) {
      throw new BadRequestException("Invalid diagnostic event");
    }
    if (Date.now() - this.windowStart > 60_000) { this.windowStart = Date.now(); this.reports = 0; }
    if (++this.reports > 60) return { accepted: false, reason: "rate_limit" };
    const event = this.diagnostics.record({ source: "browser", code: input.code as IncidentCode, operation: input.operation,
      requestId: typeof input.requestId === "string" ? input.requestId : undefined,
      status: Number.isInteger(input.status) && Number(input.status) >= 400 && Number(input.status) <= 599 ? Number(input.status) : undefined });
    return { accepted: true, id: event.id };
  }

  @Post("diagnostics/incidents/:id/resolve")
  resolve(@Param("id") id: string) {
    if (!this.diagnostics.resolve(id)) throw new NotFoundException("Incident not found");
    return { resolved: true };
  }
}
