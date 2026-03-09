import type { ModuleError, Result } from "../../lib/result";

export interface ComplianceCheck {
  code: string;
  message: string;
}

export interface CompliancePreflightReport {
  passed: boolean;
  checks: ComplianceCheck[];
}

export interface CompliancePreflight {
  run(broadcastId: string): Promise<Result<CompliancePreflightReport, ModuleError>>;
}

