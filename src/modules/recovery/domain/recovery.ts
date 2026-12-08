/**
 * RecoveryGuard domain (docs/workflows/recovery.md, invariants V1–V3).
 * Restoration requires every mandatory check PASSED (or NOT_APPLICABLE with a recorded reason). There is no bypass.
 */
import type { RECOVERY_REQUIREMENTS } from '../../../platform/configuration/schema';
import { AppError } from '../../../shared/result';
import type { RecoveryMonitor } from './monitoring';

export type RequirementType = (typeof RECOVERY_REQUIREMENTS)[number];
export type CheckStatus = 'MISSING' | 'PASSED' | 'FAILED' | 'NOT_APPLICABLE';

export interface RecoveryCheck {
  /** `REQUIREMENT` or `SERVICE_OWNER_CONFIRMED:<serviceId>`. */
  id: string;
  requirement: RequirementType;
  serviceId: string | null;
  status: CheckStatus;
  evidenceRef: string | null;
  verifiedBy: string | null;
  at: string | null;
  note: string;
}

export interface RecoveryVerification {
  round: number;
  startedAt: string;
  /** Monitoring evidence must be observed at or after this time (mitigation completion, else verification start). */
  notBefore: string;
  checks: RecoveryCheck[];
  status: 'NOT_READY' | 'READY' | 'FAILED' | 'CONFIRMED';
  confirmedBy: string | null;
  confirmedAt: string | null;
  /**
   * Metric-based monitor (Recovery Verification Engine). When present, MONITORING_HEALTHY is decided by the
   * recovery policy and cannot be passed manually. Absent on rounds stored before the engine existed.
   */
  monitor?: RecoveryMonitor | null;
}

const check = (id: string, requirement: RequirementType, serviceId: string | null): RecoveryCheck => ({
  id,
  requirement,
  serviceId,
  status: 'MISSING',
  evidenceRef: null,
  verifiedBy: null,
  at: null,
  note: '',
});

export function readiness(v: Pick<RecoveryVerification, 'checks'>): {
  status: 'NOT_READY' | 'READY' | 'FAILED';
  missing: string[];
  failed: string[];
} {
  const failed = v.checks.filter((c) => c.status === 'FAILED').map((c) => c.id);
  const missing = v.checks.filter((c) => c.status === 'MISSING').map((c) => c.id);
  return {
    status: failed.length > 0 ? 'FAILED' : missing.length > 0 ? 'NOT_READY' : 'READY',
    missing,
    failed,
  };
}

export function startVerification(input: {
  round: number;
  requirements: readonly RequirementType[];
  serviceIds: readonly string[];
  verifiedMitigation: { id: string; completedAt: string } | null;
  noMitigationReason: string | null;
  now: Date;
  monitor?: RecoveryMonitor | null;
}): RecoveryVerification {
  const checks: RecoveryCheck[] = [];
  for (const r of input.requirements) {
    if (r === 'SERVICE_OWNER_CONFIRMED') {
      for (const s of input.serviceIds) checks.push(check(`${r}:${s}`, r, s));
    } else if (r === 'MITIGATION_EXECUTED') {
      const c = check(r, r, null);
      checks.push(
        input.verifiedMitigation
          ? {
              ...c,
              status: 'PASSED',
              evidenceRef: input.verifiedMitigation.id,
              at: input.verifiedMitigation.completedAt,
              verifiedBy: 'system',
              note: 'Mitigation verified',
            }
          : {
              ...c,
              status: 'NOT_APPLICABLE',
              note: input.noMitigationReason ?? 'No mitigation was required',
            },
      );
    } else {
      checks.push(check(r, r, null));
    }
  }
  const startedAt = input.now.toISOString();
  return {
    round: input.round,
    startedAt,
    notBefore: input.verifiedMitigation?.completedAt ?? startedAt,
    checks,
    status: readiness({ checks }).status,
    confirmedBy: null,
    confirmedAt: null,
    monitor: checks.some((c) => c.requirement === 'MONITORING_HEALTHY') ? (input.monitor ?? null) : null,
  };
}

export function recordCheck(
  v: RecoveryVerification,
  checkId: string,
  outcome: 'PASSED' | 'FAILED',
  e: { by: string; evidenceRef: string; observedAt: Date; note: string },
): RecoveryVerification {
  if (v.status === 'FAILED' || v.status === 'CONFIRMED') {
    throw new AppError(
      'INVALID_TRANSITION',
      `Verification round ${v.round} is ${v.status} and no longer accepting evidence.`,
    );
  }
  const target = v.checks.find((c) => c.id === checkId);
  if (!target) throw new AppError('VALIDATION_ERROR', `Unknown recovery check '${checkId}'.`);
  if (target.requirement === 'MITIGATION_EXECUTED') {
    throw new AppError(
      'VALIDATION_ERROR',
      'The mitigation check is derived from the mitigation record and cannot be submitted.',
    );
  }
  if (target.requirement === 'MONITORING_HEALTHY' && e.observedAt.getTime() < Date.parse(v.notBefore)) {
    throw new AppError(
      'PRECONDITION_FAILED',
      'Monitoring evidence was observed before the mitigation completed and cannot prove recovery.',
    );
  }
  const checks = v.checks.map((c) =>
    c.id === checkId
      ? {
          ...c,
          status: outcome,
          evidenceRef: e.evidenceRef,
          verifiedBy: e.by,
          at: e.observedAt.toISOString(),
          note: e.note,
        }
      : c,
  );
  return { ...v, checks, status: readiness({ checks }).status };
}

export function confirm(v: RecoveryVerification, by: string, now: Date): RecoveryVerification {
  const r = readiness(v);
  if (v.status !== 'READY' || r.status !== 'READY') {
    throw new AppError('PRECONDITION_FAILED', 'Recovery is not verified.', [
      ...r.missing.map((m) => `Missing: ${m}`),
      ...r.failed.map((f) => `Failed: ${f}`),
    ]);
  }
  return { ...v, status: 'CONFIRMED', confirmedBy: by, confirmedAt: now.toISOString() };
}
