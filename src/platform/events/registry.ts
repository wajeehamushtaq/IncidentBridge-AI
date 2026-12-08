/**
 * Event registry: every (type, schemaVersion) pair has a payload schema.
 * Phases 2-5 add further events here (catalogue in docs/architecture/event-architecture.md).
 */
import { z } from 'zod';
import { AppError } from '../../shared/result';
import { envelopeSchema, type EventActor, type EventEnvelope } from './envelope';

const releaseRef = { releaseId: z.string().min(1), name: z.string() };
const band = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const incidentRef = { incidentId: z.string().min(1), title: z.string() };
const severity = z.enum(['P1', 'P2', 'P3', 'P4']);
const mitigationRef = { mitigationId: z.string().min(1), incidentId: z.string().min(1), type: z.string() };
const deployment = z.strictObject({
  deploymentId: z.string(),
  serviceId: z.string(),
  releaseId: z.string().nullable(),
  version: z.string(),
  unapproved: z.boolean(),
});

export const EVENT_SCHEMAS = {
  'PolicyActivated@1': z.strictObject({
    policyType: z.enum(['organization-configuration']),
    version: z.int().min(1),
    previousVersion: z.int().min(0),
  }),
  'ReleaseCandidateCreated@1': z.strictObject({ ...releaseRef, serviceIds: z.array(z.string()) }),
  'ReleaseEvidenceAdded@1': z.strictObject({
    ...releaseRef,
    evidenceId: z.string(),
    kind: z.string(),
    outcome: z.enum(['PASSED', 'FAILED', 'INFO']),
  }),
  'ReleaseRiskAssessed@1': z.strictObject({
    ...releaseRef,
    score: z.number().min(0).max(100),
    band,
    decision: z.enum(['ELIGIBLE', 'BLOCKED']),
    configVersion: z.int().min(1),
  }),
  'ReleaseBlocked@1': z.strictObject({ ...releaseRef, reasons: z.array(z.string()) }),
  'ReleaseApprovalRequested@1': z.strictObject({ ...releaseRef, requiredRoles: z.array(z.string()) }),
  'ReleaseApprovalRecorded@1': z.strictObject({
    ...releaseRef,
    approverAccountId: z.string(),
    satisfiedRole: z.string(),
    remainingRoles: z.array(z.string()),
  }),
  'ReleaseApproved@1': z.strictObject({ ...releaseRef, approverAccountIds: z.array(z.string()) }),
  'ReleaseRejected@1': z.strictObject({ ...releaseRef, reason: z.string() }),
  'ReleaseCancelled@1': z.strictObject({ ...releaseRef, reason: z.string() }),
  'ReleaseDeploymentStateChanged@1': z.strictObject({
    ...releaseRef,
    deploymentId: z.string(),
    from: z.string(),
    to: z.string(),
  }),

  // Release Management: deployments (simulated source in the MVP)
  'DeploymentStarted@1': deployment,
  'DeploymentCompleted@1': deployment,
  'DeploymentFailed@1': deployment,
  'DeploymentRolledBack@1': deployment,

  // Incident Management
  'MonitoringAlertReceived@1': z.strictObject({
    incidentId: z.string(),
    alertId: z.string(),
    serviceId: z.string(),
    signal: z.string(),
    merged: z.boolean(),
  }),
  'IncidentDeclared@1': z.strictObject({
    ...incidentRef,
    severity,
    serviceIds: z.array(z.string()),
    source: z.enum(['MANUAL', 'ALERT']),
  }),
  'IncidentTriaged@1': z.strictObject({ ...incidentRef, severity, commanderId: z.string() }),
  'IncidentInvestigationStarted@1': z.strictObject({ ...incidentRef }),
  'IncidentEvidenceAdded@1': z.strictObject({ ...incidentRef, evidenceId: z.string(), kind: z.string() }),
  'IncidentClassified@1': z.strictObject({
    ...incidentRef,
    classification: z.string(),
    hypotheses: z.array(z.strictObject({ id: z.string(), confidence: z.string(), status: z.string() })),
  }),
  'IncidentCauseDecided@1': z.strictObject({
    ...incidentRef,
    causeId: z.string(),
    decision: z.enum(['CONFIRMED', 'REJECTED']),
  }),
  'IncidentClosed@1': z.strictObject({ ...incidentRef, reason: z.string() }),
  'RecoveryVerificationStarted@1': z.strictObject({
    ...incidentRef,
    round: z.int().min(1),
    checks: z.array(z.string()),
  }),
  'RecoveryEvidenceReceived@1': z.strictObject({
    ...incidentRef,
    checkId: z.string(),
    outcome: z.enum(['PASSED', 'FAILED']),
  }),
  'RecoveryVerificationFailed@1': z.strictObject({
    ...incidentRef,
    round: z.int().min(1),
    failedChecks: z.array(z.string()),
  }),
  'ServiceRestored@1': z.strictObject({ ...incidentRef, confirmedBy: z.string(), round: z.int().min(1) }),
  'IncidentReopened@1': z.strictObject({ ...incidentRef, reason: z.string() }),
  /** Recovery Verification Engine: emitted when the monitor decision changes (not on every sample). */
  'RecoveryMonitorEvaluated@1': z.strictObject({
    ...incidentRef,
    round: z.int().min(1),
    status: z.enum(['MONITORING', 'RECOVERED', 'REGRESSED', 'RECOVERY_FAILED']),
    effect: z.enum(['NONE', 'CHECK_PASSED', 'CHECK_FAILED', 'REOPENED']),
    services: z.array(z.strictObject({ serviceId: z.string(), status: z.string() })),
    simulated: z.boolean(),
  }),

  // Continuous Learning
  'PostmortemPublished@1': z.strictObject({
    ...incidentRef,
    postmortemId: z.string(),
    tags: z.array(z.string()),
    preventionActionIds: z.array(z.string()),
  }),
  'PreventiveActionCreated@1': z.strictObject({
    incidentId: z.string(),
    actionId: z.string(),
    taskId: z.string(),
  }),
  'PreventiveActionCompleted@1': z.strictObject({
    incidentId: z.string(),
    actionId: z.string(),
    serviceId: z.string(),
  }),
  'PolicyProposalCreated@1': z.strictObject({
    proposalId: z.string(),
    sourceIncidentId: z.string(),
    gateId: z.string(),
  }),
  'PolicyProposalDecided@1': z.strictObject({
    proposalId: z.string(),
    decision: z.enum(['ACTIVATED', 'REJECTED']),
    configVersion: z.int().min(0),
  }),
  'IncidentMitigationStateChanged@1': z.strictObject({ ...incidentRef, from: z.string(), to: z.string() }),

  // Response Orchestration
  'ResponseTasksPlanned@1': z.strictObject({ incidentId: z.string(), taskIds: z.array(z.string()).min(1) }),
  'ResponseTaskAssigned@1': z.strictObject({
    incidentId: z.string(),
    taskId: z.string(),
    teamId: z.string(),
    jiraIssueKey: z.string(),
  }),
  'ResponseTaskAcknowledged@1': z.strictObject({
    incidentId: z.string(),
    taskId: z.string(),
    jiraIssueKey: z.string(),
    status: z.string(),
  }),

  // Mitigation Management
  'MitigationProposed@1': z.strictObject({
    ...mitigationRef,
    riskLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']),
    requiredRoles: z.array(z.string()),
  }),
  'MitigationApprovalRecorded@1': z.strictObject({
    ...mitigationRef,
    approverAccountId: z.string(),
    role: z.string(),
  }),
  'MitigationApproved@1': z.strictObject({ ...mitigationRef, approverAccountIds: z.array(z.string()) }),
  'MitigationRejected@1': z.strictObject({ ...mitigationRef, reason: z.string() }),
  'MitigationCancelled@1': z.strictObject({ ...mitigationRef, reason: z.string() }),
  'MitigationExpired@1': z.strictObject({ ...mitigationRef }),
  'MitigationExecutionStarted@1': z.strictObject({ ...mitigationRef, executorAccountId: z.string() }),
  'MitigationExecuted@1': z.strictObject({ ...mitigationRef, outcome: z.enum(['SUCCESS', 'FAILURE']) }),
} as const;

export type EventKey = keyof typeof EVENT_SCHEMAS;
type Key = EventKey;
type TypeOf<K extends string> = K extends `${infer T}@${string}` ? T : never;
type VersionOf<K extends string> = K extends `${string}@${infer V extends number}` ? V : never;
export type EventType = TypeOf<Key>;
export type PayloadOf<K extends Key> = z.infer<(typeof EVENT_SCHEMAS)[K]>;

export interface NewEvent<K extends Key> {
  key: K;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  causationId?: string;
  actor?: EventActor;
  payload: PayloadOf<K>;
}

/** Any NewEvent, as a discriminated union on `key`. */
export type AnyNewEvent = { [K in Key]: NewEvent<K> }[Key];

export function createEvent<K extends Key>(
  e: NewEvent<K>,
  eventId: string,
  at: Date,
): EventEnvelope<PayloadOf<K>> {
  const [type, version] = e.key.split('@') as [TypeOf<K>, string];
  const payload = EVENT_SCHEMAS[e.key].parse(e.payload) as PayloadOf<K>;
  const env: EventEnvelope<PayloadOf<K>> = {
    eventId,
    type,
    schemaVersion: Number(version) as VersionOf<K>,
    aggregateType: e.aggregateType,
    aggregateId: e.aggregateId,
    aggregateVersion: e.aggregateVersion,
    occurredAt: at.toISOString(),
    correlationId: e.correlationId,
    payload,
  };
  if (e.causationId) env.causationId = e.causationId;
  if (e.actor) env.actor = e.actor;
  return env;
}

/**
 * Validates an incoming envelope and its versioned payload.
 * Throws a non-retryable AppError('VALIDATION_ERROR') for unknown or invalid events.
 */
export function parseEvent(raw: unknown): EventEnvelope {
  const env = envelopeSchema.safeParse(raw);
  if (!env.success)
    throw new AppError(
      'VALIDATION_ERROR',
      'Invalid event envelope.',
      env.error.issues.map((i) => i.message),
    );
  const key = `${env.data.type}@${env.data.schemaVersion}`;
  const schema = (EVENT_SCHEMAS as Record<string, z.ZodType>)[key];
  if (!schema) throw new AppError('VALIDATION_ERROR', `Unknown event type/version '${key}'.`);
  const payload = schema.safeParse(env.data.payload);
  if (!payload.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Invalid payload for '${key}'.`,
      payload.error.issues.map((i) => i.message),
    );
  }
  return { ...env.data, payload: payload.data };
}
