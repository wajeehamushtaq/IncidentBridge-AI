/**
 * OrganizationConfiguration schema (docs/specifications/administration.md).
 * Structural rules live here; cross-reference rules live in validate.ts.
 */
import { z } from 'zod';
import { ROLES } from '../authorization/roles';

export const SEVERITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const RISK_FACTORS = [
  'change_complexity',
  'qa_coverage',
  'historical_recurrence',
  'db_migration',
  'dependency_impact',
  'rollback_readiness',
  'business_timing',
] as const;
export type RiskFactorKey = (typeof RISK_FACTORS)[number];

export const GATE_EVIDENCE_KINDS = [
  'LOAD_TEST',
  'QA_RESULT',
  'ROLLBACK_PLAN',
  'RISK_ACCEPTANCE',
  'PREVENTION_DONE',
] as const;

export const CLASSIFICATIONS = [
  'DEPLOYMENT_CORRELATED',
  'INFRASTRUCTURE',
  'THIRD_PARTY',
  'UNKNOWN',
  'INSUFFICIENT_EVIDENCE',
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const ALERT_SIGNALS = ['error_rate', 'latency', 'availability', 'infra'] as const;
export type AlertSignal = (typeof ALERT_SIGNALS)[number];

export const RECOVERY_REQUIREMENTS = [
  'MONITORING_HEALTHY',
  'QA_REGRESSION_PASSED',
  'SERVICE_OWNER_CONFIRMED',
  'MITIGATION_EXECUTED',
] as const;

/**
 * Recovery Verification Engine metrics (docs/specifications/recovery-verification.md).
 * Provider-independent names; an adapter maps its provider's metrics onto these.
 */
export const RECOVERY_METRICS = [
  'error_rate_5xx_pct',
  'latency_p95_ms',
  'latency_p99_ms',
  'cpu_pct',
  'memory_pct',
  'queue_lag_seconds',
  'availability_pct',
  'synthetic_check_pass_pct',
] as const;
export type RecoveryMetric = (typeof RECOVERY_METRICS)[number];
export const METRIC_OPERATORS = ['LT', 'LTE', 'GT', 'GTE'] as const;
export type MetricOperator = (typeof METRIC_OPERATORS)[number];

const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,40}$/, 'Use lowercase letters, digits and dashes (max 41).');
const accountId = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(120);
const role = z.enum(ROLES);
const severityRecord = <T extends z.ZodType>(t: T) => z.strictObject({ P1: t, P2: t, P3: t, P4: t });

export const serviceSchema = z.strictObject({
  id: slug,
  name,
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  customerFacing: z.boolean(),
  ownerTeamId: slug,
  ownerAccountIds: z.array(accountId).max(20),
  dependsOn: z.array(slug).max(50),
  /** EXTERNAL = a third-party dependency (vendor) modelled in the registry so outages propagate impact. */
  kind: z.enum(['INTERNAL', 'EXTERNAL']).optional(),
  /** Runbooks and docs configured by admins (e.g. Confluence page URLs). Shown in the context graph as CONFIGURED. */
  runbooks: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(120),
        url: z.url({ protocol: /^https$/ }).max(500),
      }),
    )
    .max(10)
    .optional(),
});

export const teamSchema = z.strictObject({
  id: slug,
  name,
  defaultAssigneeAccountId: accountId.optional(),
  memberAccountIds: z.array(accountId).max(200),
});

export const gateSchema = z.strictObject({
  id: slug,
  name,
  mandatory: z.boolean(),
  when: z.strictObject({
    hasDbMigration: z.boolean().optional(),
    serviceIds: z.array(slug).optional(),
    tagsAny: z.array(z.string().min(1).max(40)).optional(),
    recurrenceAtLeast: z.int().min(1).optional(),
    always: z.boolean().optional(),
  }),
  /** The gate passes when evidence of ANY of these kinds is present and passing. */
  requiresAnyOf: z.array(z.enum(GATE_EVIDENCE_KINDS)).min(1),
  explanation: z.string().max(400),
});

/**
 * A recovery policy decides MONITORING_HEALTHY from metric samples. Healthy = every condition meets `threshold`.
 * Regression = a metric crosses its (worse) `regressionThreshold` in `regressionConsecutive` consecutive samples.
 */
export const recoveryPolicySchema = z.strictObject({
  id: slug,
  name,
  /** Services this policy applies to. A service without a matching policy uses the `isDefault` policy, if any. */
  serviceIds: z.array(slug).max(50),
  isDefault: z.boolean().default(false),
  conditions: z
    .array(
      z.strictObject({
        metric: z.enum(RECOVERY_METRICS),
        operator: z.enum(METRIC_OPERATORS),
        threshold: z.number().finite().min(0),
        regressionThreshold: z.number().finite().min(0).optional(),
      }),
    )
    .min(1)
    .max(RECOVERY_METRICS.length),
  /** Healthy samples must span at least this long, with no gap larger than maxSampleGapMinutes. */
  healthyWindowMinutes: z.int().min(1).max(240),
  minConsecutiveHealthy: z.int().min(1).max(100),
  regressionConsecutive: z.int().min(1).max(20).default(2),
  /** Not recovered by startedAt + timeout -> RECOVERY_FAILED. */
  recoveryTimeoutMinutes: z.int().min(5).max(1440),
  /** After restoration, a regression within this window reopens the incident automatically. 0 = off. */
  postRestoreWatchMinutes: z.int().min(0).max(1440).default(30),
  /** A gap between samples larger than this breaks the healthy streak (missing data is UNKNOWN). */
  maxSampleGapMinutes: z.int().min(1).max(60).default(5),
});
export type RecoveryPolicy = z.infer<typeof recoveryPolicySchema>;

export const configurationSchema = z.strictObject({
  schemaVersion: z.literal(1),
  organization: z.strictObject({
    name,
    timezone: z.string().min(1).max(64),
    demoMode: z.boolean(),
  }),
  services: z.array(serviceSchema).max(200),
  teams: z.array(teamSchema).max(100),
  roleAssignments: z.array(z.strictObject({ accountId, roles: z.array(role).min(1) })).max(500),
  jira: z
    .strictObject({
      projectKey: z
        .string()
        .regex(/^[A-Z][A-Z0-9]{1,9}$/, 'Jira project keys are 2-10 uppercase letters/digits.'),
      taskIssueTypeName: name,
      linkTypeName: name,
      label: z.string().regex(/^[a-z0-9-]{1,40}$/),
    })
    .nullable(),
  riskConfig: z.strictObject({
    weights: z.strictObject(
      Object.fromEntries(RISK_FACTORS.map((k) => [k, z.number().min(0).max(100)])) as Record<
        RiskFactorKey,
        z.ZodNumber
      >,
    ),
    unknownPenalty: z.number().min(0.5).max(1),
    bands: z.strictObject({
      medium: z.number().min(1).max(99),
      high: z.number().min(1).max(99),
      critical: z.number().min(1).max(100),
    }),
    gates: z.array(gateSchema).max(50),
    /** Change-freeze or peak-business windows (business_timing factor). */
    freezeWindows: z
      .array(z.strictObject({ name, start: z.iso.datetime(), end: z.iso.datetime() }))
      .max(50)
      .default([]),
  }),
  approvalPolicy: z.strictObject({
    /** Each required role must be satisfied by a different approver (separation of duties). */
    release: z.strictObject({
      LOW: z.array(role).min(1),
      MEDIUM: z.array(role).min(1),
      HIGH: z.array(role).min(1),
      CRITICAL: z.array(role).min(1),
    }),
    mitigation: severityRecord(z.array(role)),
    approvalTtlMinutes: z.int().min(5).max(1440),
  }),
  recoveryRequirements: severityRecord(z.array(z.enum(RECOVERY_REQUIREMENTS))),
  /** Metric-based recovery policies (Recovery Verification Engine). Empty = MONITORING_HEALTHY is manual/signal-based. */
  recoveryPolicies: z.array(recoveryPolicySchema).max(50).default([]),
  postmortemRequiredFor: z.array(z.enum(SEVERITIES)),
  /** Ordered: first matching rule wins. No match -> defaultSeverity. */
  severityRules: z
    .array(
      z.strictObject({
        when: z.strictObject({
          signals: z.array(z.enum(ALERT_SIGNALS)).optional(),
          maxTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
          customerFacing: z.boolean().optional(),
        }),
        severity: z.enum(SEVERITIES),
      }),
    )
    .max(50)
    .default([]),
  defaultSeverity: z.enum(SEVERITIES).default('P3'),
  /**
   * Response policies (docs/specifications/team-orchestrator.md): every matching policy contributes its tasks.
   * Title placeholders: {incident} {severity} {services}.
   */
  responsePolicies: z
    .array(
      z.strictObject({
        id: slug,
        when: z.strictObject({
          severities: z.array(z.enum(SEVERITIES)).optional(),
          classifications: z.array(z.enum(CLASSIFICATIONS)).optional(),
        }),
        tasks: z
          .array(
            z.strictObject({
              key: slug,
              teamId: slug,
              title: z.string().trim().min(3).max(150),
              instructions: z.string().max(1000).default(''),
              dependsOn: z.array(slug).max(10).default([]),
            }),
          )
          .min(1)
          .max(10),
      }),
    )
    .max(20)
    .default([]),
  /** Team that receives mitigation execution tasks. null = owner team of the incident's first service. */
  mitigationExecutorTeamId: slug.nullable().default(null),
  windows: z.strictObject({
    dedupMinutes: z.int().min(1).max(1440),
    correlationMinutes: z.int().min(5).max(2880),
    monitoringMinutes: z.int().min(5).max(2880),
  }),
  tags: z.array(z.string().regex(/^[a-z0-9-]{1,40}$/)).max(100),
});

export type OrganizationConfiguration = z.infer<typeof configurationSchema>;
export type ServiceConfig = z.infer<typeof serviceSchema>;
export type TeamConfig = z.infer<typeof teamSchema>;
export type GateConfig = z.infer<typeof gateSchema>;
