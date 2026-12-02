import { invoke } from '@forge/bridge';

/** Mirrors src/shared/result.ts on the backend. The frontend never decides permissions. It only shows them. */
export interface ErrorDetail {
  code: string;
  message: string;
  reasons?: string[];
}
export type Result<T> = { ok: true; data: T } | { ok: false; error: ErrorDetail };

export async function call<T>(name: string, payload: Record<string, unknown> = {}): Promise<Result<T>> {
  try {
    // No metadata is requested, so the body is the Result itself.
    return (await invoke<Result<T>>(name, payload)) as Result<T>;
  } catch {
    return { ok: false, error: { code: 'NETWORK', message: 'Could not reach IncidentBridge. Try again.' } };
  }
}

export interface MeView {
  accountId: string;
  roles: string[];
  teamIds: string[];
  isJiraAdmin: boolean;
  bootstrap: boolean;
  configVersion: number;
  demoMode: boolean;
}

export interface ValidationIssue {
  path: string;
  message: string;
}
export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}
export interface DraftView {
  draft: unknown;
  activeVersion: number;
  savedBy?: string;
  savedAt?: string;
  stale: boolean;
  validation: ValidationResult;
}
export interface SelfTestCheck {
  name: string;
  passed: boolean;
  detail: string;
}
