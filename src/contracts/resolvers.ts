/**
 * Resolver input contracts (contracts/api/resolvers.md).
 * Every input is strict: unknown fields such as `roles`, `accountId` or `force` are rejected.
 */
import { z } from 'zod';
import { INCIDENT_INPUTS } from './incident';
import { LEARNING_INPUTS } from './learning';
import { MITIGATION_INPUTS } from './mitigation';
import { RELEASE_INPUTS } from './release';

export const emptyInput = z.strictObject({});

export const RESOLVER_INPUTS = {
  'me.get': emptyInput,
  'config.getDraft': emptyInput,
  'config.saveDraft': z.strictObject({ draft: z.unknown(), baseVersion: z.int().min(0).optional() }),
  'config.discardDraft': emptyInput,
  'config.validate': emptyInput,
  'config.activate': z.strictObject({ expectedVersion: z.int().min(0) }),
  'ops.selfTest': emptyInput,
  'config.loadTemplate': z.strictObject({ template: z.enum(['nexawork']) }),
  'demo.seedHistory': emptyInput,
  ...RELEASE_INPUTS,
  ...INCIDENT_INPUTS,
  ...MITIGATION_INPUTS,
  ...LEARNING_INPUTS,
  'release.deployments': z.strictObject({ releaseId: z.string().min(1).max(64) }),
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
