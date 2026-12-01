/** Ingestion contract v1 (contracts/api/resolvers.md, "Ingestion Contract"). Strict schemas, bounded sizes. */
import { z } from 'zod';
import { ALERT_SIGNALS } from '../platform/configuration/schema';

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
export type IncidentIngestionEvent = Exclude<IngestionEvent, { type: 'MitigationResult' | 'QaResult' }>;
export type QaResultEvent = Extract<IngestionEvent, { type: 'QaResult' }>;
export type DeploymentIngestEvent = Extract<IngestionEvent, { type: 'DeploymentEvent' }>;
