import { Controller, Get } from "@nestjs/common";

@Controller()
export class HealthController {
  @Get("health")
  health() {
    return {
      service: "word-automation-server",
      status: "ok",
      timestamp: new Date().toISOString(),
    };
  }
}
