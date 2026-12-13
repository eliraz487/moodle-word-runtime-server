import { Global, Module } from "@nestjs/common";
import { DiagnosticsController } from "./diagnostics.controller";
import { DiagnosticsService } from "./diagnostics.service";

@Global()
@Module({ controllers: [DiagnosticsController], providers: [DiagnosticsService], exports: [DiagnosticsService] })
export class DiagnosticsModule {}
