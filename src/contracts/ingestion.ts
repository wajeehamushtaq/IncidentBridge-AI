/** Ingestion contract v1 (contracts/api/resolvers.md, "Ingestion Contract"). Strict schemas, bounded sizes. */
import { z } from 'zod';
import { ALERT_SIGNALS, RECOVERY_METRICS, type RecoveryMetric } from '../platform/configuration/schema';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);
const ext = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);
const text = z.string().max(500);

const envelope = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z.strictObject({
    schemaVersion: z.literal(1),
    type: z.literal(type),
    source: z.literal('SIMULATOR'),
    id: ext,
    occurredAt: z.iso.datetime(),
    data,
  });

export const ingestionSchema = z.discriminatedUnion('type', [
  envelope(
    'MonitoringAlert',
    z.strictObject({
      alertId: ext,
      fingerprint: ext.optional(),
      service: slug,
      signal: z.enum(ALERT_SIGNALS),
      value: z.number().finite(),
      threshold: z.number().finite(),
      status: z.enum(['FIRING', 'RESOLVED']),
      summary: text,
    }),
  ),
  envelope(
    'DeploymentEvent',
    z.strictObject({
      deploymentId: ext,
      releaseId: z.string().min(1).max(64).optional(),
      service: slug,
      phase: z.enum(['STARTED', 'COMPLETED', 'FAILED', 'ROLLED_BACK']),
      version: z.string().min(1).max(40),
      /** Target environment (dashboard filter). Absent = production. */
      environment: z.enum(['production', 'staging', 'development']).optional(),
      /** Change metadata from the CI/CD pipeline (simulated source in the MVP). Untrusted text: sanitized. */
      changes: z
        .strictObject({
          pullRequests: z
            .array(
              z.strictObject({
                id: ext,
                title: text.min(1),
                url: z
                  .url({ protocol: /^https$/ })
                  .max(500)
                  .optional(),
                author: z.string().max(100).optional(),
                repository: ext.optional(),
              }),
            )
            .max(10)
            .default([]),
          commits: z
            .array(z.strictObject({ sha: z.string().regex(/^[0-9a-f]{7,40}$/), message: text.min(1) }))
            .max(20)
            .default([]),
          migrations: z
            .array(z.strictObject({ id: ext, description: text.min(1), reversible: z.boolean() }))
            .max(5)
            .default([]),
        })
        .optional(),
    }),
  ),
  envelope(
    'HealthSignal',
    z.strictObject({ service: slug, healthy: z.boolean(), summary: text.default('') }),
  ),
  envelope(
    'QaResult',
    z
      .strictObject({
        suiteId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/),
        kind: z.enum(['REGRESSION', 'LOAD_TEST', 'SMOKE']),
        passed: z.boolean(),
        total: z.int().min(0),
        failed: z.int().min(0),
        incidentId: z.string().min(1).max(64).optional(),
        releaseId: z.string().min(1).max(64).optional(),
        url: z
          .url({ protocol: /^https$/ })
          .max(500)
          .optional(),
      })
      .refine((d) => d.incidentId || d.releaseId, 'incidentId or releaseId is required'),
  ),
  envelope(
    'MitigationResult',
    z.strictObject({ mitigationId: ext, outcome: z.enum(['SUCCESS', 'FAILURE']), summary: text.min(1) }),
  ),
  envelope(
    'MetricSample',
    z.strictObject({
      service: slug,
      /** Monitoring provider that produced the sample (label only; the envelope source stays SIMULATOR). */
      provider: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
      metrics: z
        .strictObject(
          Object.fromEntries(
            RECOVERY_METRICS.map((m) => [m, z.number().finite().min(0).max(10_000_000).optional()]),
          ) as Record<RecoveryMetric, z.ZodOptional<z.ZodNumber>>,
        )
        .refine((m) => Object.values(m).some((v) => v !== undefined), 'At least one metric is required.'),
    }),
  ),
  envelope(
    'EvidenceEvent',
    z.strictObject({
      service: slug,
      kind: z.enum(['INFRA_EVENT', 'VENDOR_STATUS', 'METRIC', 'LOG_EXCERPT']),
      summary: text.min(1),
    }),
  ),
]);

export type IngestionEvent = z.infer<typeof ingestionSchema>;
export type MonitoringAlertEvent = Extract<IngestionEvent, { type: 'MonitoringAlert' }>;
export type IncidentIngestionEvent = Exclude<
  IngestionEvent,
  { type: 'MitigationResult' | 'QaResult' | 'MetricSample' }
>;
export type MetricSampleEvent = Extract<IngestionEvent, { type: 'MetricSample' }>;
export type QaResultEvent = Extract<IngestionEvent, { type: 'QaResult' }>;
export type DeploymentIngestEvent = Extract<IngestionEvent, { type: 'DeploymentEvent' }>;
