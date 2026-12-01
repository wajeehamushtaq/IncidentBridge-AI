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

export const ALERT_SIGNALS = ['error_rate', 'latency', 'availability', 'infra'] as const;
export type AlertSignal = (typeof ALERT_SIGNALS)[number];

export const RECOVERY_REQUIREMENTS = [
  'MONITORING_HEALTHY',
  'QA_REGRESSION_PASSED',
  'SERVICE_OWNER_CONFIRMED',
  'MITIGATION_EXECUTED',
] as const;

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
