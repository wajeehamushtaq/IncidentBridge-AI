/**
 * Resolver input contracts (contracts/api/resolvers.md).
 * Every input is strict: unknown fields such as `roles`, `accountId` or `force` are rejected.
 */
import { z } from 'zod';
import { ROLES } from '../platform/authorization/roles';
import { DEMO_SCENARIO_KEYS } from '../platform/demo/scenarios';
import { TELEMETRY_PROFILES } from '../modules/recovery/domain/monitoring';
import { dashboardInput } from './dashboard';
import { INCIDENT_INPUTS } from './incident';
import { LEARNING_INPUTS } from './learning';
import { MITIGATION_INPUTS } from './mitigation';
import { RELEASE_INPUTS } from './release';

export const emptyInput = z.strictObject({});

export const RESOLVER_INPUTS = {
  'me.get': emptyInput,
  'dashboard.get': dashboardInput,
  'config.getDraft': emptyInput,
  'config.saveDraft': z.strictObject({ draft: z.unknown(), baseVersion: z.int().min(0).optional() }),
  'config.discardDraft': emptyInput,
  'config.validate': emptyInput,
  'config.activate': z.strictObject({ expectedVersion: z.int().min(0) }),
  'ops.selfTest': emptyInput,
  'config.loadTemplate': z.strictObject({ template: z.enum(['nexawork']) }),
  'demo.seedHistory': emptyInput,
  'demo.runScenario': z.strictObject({ scenario: z.enum(DEMO_SCENARIO_KEYS) }),
  'demo.listScenarios': emptyInput,
  'demo.reset': emptyInput,
  'config.getRoles': emptyInput,
  'config.setRoles': z.strictObject({
    assignments: z
      .array(
        z.strictObject({
          accountId: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/),
          roles: z.array(z.enum(ROLES)).max(ROLES.length),
        }),
      )
      .max(500),
    expectedVersion: z.int().min(1),
  }),
  ...RELEASE_INPUTS,
  ...INCIDENT_INPUTS,
  ...MITIGATION_INPUTS,
  ...LEARNING_INPUTS,
  'release.deployments': z.strictObject({ releaseId: z.string().min(1).max(64) }),
  'context.get': z.strictObject({ incidentId: z.string().min(1).max(64) }),
  // Recovery Verification Engine
  'recovery.collectTelemetry': z.strictObject({ incidentId: z.string().min(1).max(64) }),
  'demo.getTelemetryProfiles': emptyInput,
  'demo.setTelemetryProfile': z.strictObject({
    serviceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/),
    profile: z.enum(TELEMETRY_PROFILES),
  }),
} as const;

export type ResolverName = keyof typeof RESOLVER_INPUTS;
export type ResolverInput<N extends ResolverName> = z.infer<(typeof RESOLVER_INPUTS)[N]>;

export interface MeView {
  accountId: string;
  roles: string[];
  teamIds: string[];
  isJiraAdmin: boolean;
  bootstrap: boolean;
  configVersion: number;
  demoMode: boolean;
}
