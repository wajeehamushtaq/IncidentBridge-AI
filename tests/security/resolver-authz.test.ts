/**
 * Authorization sweep over EVERY Custom UI resolver, through the real resolver module and the real
 * composition root (only the Forge storage/Jira/queue adapters are replaced by in-memory fakes).
 * Threat model: elevation of privilege via a direct `invoke` from a tampered frontend.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { RESOLVER_INPUTS, type ResolverName } from '../../src/contracts/resolvers';

const shared = vi.hoisted(() => ({
  defs: new Map<string, (req: { payload: unknown; context: unknown }) => Promise<unknown>>(),
  // Filled lazily in the mocks (classes are created after module init).
  fakes: {} as Record<string, unknown>,
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, fn: (req: { payload: unknown; context: unknown }) => Promise<unknown>) {
      shared.defs.set(name, fn);
    }
    getDefinitions() {
      return {};
    }
  },
}));

async function fakes() {
  if (!shared.fakes.store) {
    const m = await import('../../src/integrations/memory');
    const clock = new m.FixedClock(new Date('2026-12-03T10:00:00.000Z'));
    shared.fakes.clock = clock;
    shared.fakes.store = new m.InMemoryTransactionalStore();
    shared.fakes.kv = new m.InMemoryKeyValueStore(clock);
    shared.fakes.publisher = new m.RecordingPublisher();
    shared.fakes.jira = new m.FakeJira();
    shared.fakes.lookup = new m.InMemoryJiraLookup();
  }
  return shared.fakes as Record<string, object>;
}

vi.mock('../../src/integrations/forge/storage', async () => {
  const f = await fakes();
  return {
    MAX_TRANSACTION_OPS: 25,
    ForgeTransactionalStore: function () {
      return f.store;
    },
    ForgeEntityQuery: function () {
      return f.store;
    },
    ForgeKeyValueStore: function () {
      return f.kv;
    },
  };
});
vi.mock('../../src/integrations/forge/platform', async () => {
  const f = await fakes();
  return {
    DOMAIN_EVENTS_QUEUE: 'domain-events',
    ForgeQueuePublisher: function () {
      return f.publisher;
    },
    JiraPlatformIdentity: function () {
      return { isJiraAdmin: async (id: string) => id === 'admin-1' };
    },
    ForgeJiraIssueLookup: function () {
      return f.lookup;
    },
  };
});
vi.mock('../../src/integrations/forge/jira-tasks', async () => {
  const f = await fakes();
  return {
    ForgeJiraTaskGateway: function () {
      return f.jira;
    },
  };
});
vi.mock('../../src/integrations/forge/self-test', () => ({ runStorageSelfTest: async () => [] }));

const ADMIN = 'admin-1';
const STRANGER = 'stranger-1'; // signed in to Jira, but no IncidentBridge role
const ID = 'x-1';

/** A schema-valid payload for every resolver, so a refusal can never be a mere validation error. */
const PAYLOADS: Record<ResolverName, Record<string, unknown>> = {
  'me.get': {},
  'config.getDraft': {},
  'config.saveDraft': { draft: {}, baseVersion: 1 },
  'config.discardDraft': {},
  'config.validate': {},
  'config.activate': { expectedVersion: 1 },
  'ops.selfTest': {},
  'config.loadTemplate': { template: 'nexawork' },
  'demo.seedHistory': {},
  'demo.runScenario': { scenario: 'deployment-regression' },
  'demo.listScenarios': {},
  'dashboard.get': { from: '2026-12-01', to: '2026-12-31' },
  'demo.reset': {},
  'config.getRoles': {},
  'config.setRoles': { assignments: [{ accountId: STRANGER, roles: ['ADMIN'] }], expectedVersion: 1 },
  'release.formOptions': {},
  'release.list': {},
  'release.get': { releaseId: ID },
  'release.timeline': { releaseId: ID },
  'release.create': {
    name: 'Booking 2.5',
    serviceIds: ['booking-api'],
    changeProfile: {
      complexity: 'LOW',
      hasDbMigration: false,
      dbMigrationReversible: null,
      requiredQaSuites: [],
    },
  },
  'release.addEvidence': {
    releaseId: ID,
    expectedVersion: 1,
    evidence: { kind: 'MANUAL_NOTE', outcome: 'INFO', summary: 'note' },
  },
  'release.submitForAssessment': { releaseId: ID, expectedVersion: 1 },
  'release.approve': { releaseId: ID, expectedVersion: 1 },
  'release.reject': { releaseId: ID, expectedVersion: 1, reason: 'not acceptable now' },
  'release.cancel': { releaseId: ID, expectedVersion: 1, reason: 'cancelled' },
  'release.deployments': { releaseId: ID },
  'incident.formOptions': {},
  'incident.list': {},
  'incident.get': { incidentId: ID },
  'incident.timeline': { incidentId: ID },
  'incident.declare': { title: 'Checkout is down', serviceIds: ['booking-api'], severity: 'P1' },
  'incident.triage': { incidentId: ID, expectedVersion: 1, severity: 'P1', commanderAccountId: STRANGER },
  'incident.startInvestigation': { incidentId: ID, expectedVersion: 1 },
  'incident.addEvidence': {
    incidentId: ID,
    expectedVersion: 1,
    evidence: { kind: 'MANUAL_NOTE', summary: 'x' },
  },
  'incident.decideCause': {
    incidentId: ID,
    expectedVersion: 1,
    causeId: 'c-1',
    decision: 'CONFIRMED',
    note: 'it was the deploy',
  },
  'incident.dismiss': { incidentId: ID, expectedVersion: 1, reason: 'false positive alert' },
  'incident.tasks': { incidentId: ID },
  'incident.syncTasks': { incidentId: ID },
  'mitigation.list': { incidentId: ID },
  'mitigation.propose': { incidentId: ID, type: 'ROLLBACK', description: 'roll back 2.4.0' },
  'mitigation.approve': { mitigationId: ID, expectedVersion: 1 },
  'mitigation.reject': { mitigationId: ID, expectedVersion: 1, reason: 'too risky right now' },
  'mitigation.cancel': { mitigationId: ID, expectedVersion: 1, reason: 'not needed' },
  'mitigation.startExecution': { mitigationId: ID, expectedVersion: 1 },
  'mitigation.recordExecution': { mitigationId: ID, expectedVersion: 1, outcome: 'SUCCESS', summary: 'done' },
  'incident.skipMitigation': { incidentId: ID, expectedVersion: 1, reason: 'resolved on its own' },
  'incident.submitRecoveryCheck': {
    incidentId: ID,
    expectedVersion: 1,
    checkId: 'chk-1',
    outcome: 'PASSED',
    summary: 'all good',
  },
  'incident.confirmRestoration': { incidentId: ID, expectedVersion: 1 },
  'incident.close': { incidentId: ID, expectedVersion: 1 },
  'incident.reopen': { incidentId: ID, expectedVersion: 1, reason: 'errors came back' },
  'postmortem.get': { incidentId: ID },
  'postmortem.generate': { incidentId: ID },
  'postmortem.update': { incidentId: ID, expectedVersion: 1, patch: { summary: 's' } },
  'postmortem.publish': { incidentId: ID, expectedVersion: 1 },
  'policyProposal.list': {},
  'policyProposal.activate': { proposalId: ID, expectedConfigVersion: 1 },
  'policyProposal.reject': { proposalId: ID, reason: 'not a good gate' },
  'audit.listGlobal': {},
  'audit.verifyChain': { correlationId: `incident:${ID}` },
  'recovery.collectTelemetry': { incidentId: ID },
  'context.get': { incidentId: ID },
  'demo.getTelemetryProfiles': {},
  'demo.setTelemetryProfile': { serviceId: 'booking-api', profile: 'REGRESSING' },
};

/** Only these may succeed for a signed-in user without a role (they reveal nothing about the organisation). */
const OPEN_TO_ANY_AUTHENTICATED: ResolverName[] = ['me.get'];

type R = { ok: boolean; error?: { code: string } };
const call = async (name: string, payload: unknown, accountId?: string) =>
  (await shared.defs.get(name)!({ payload, context: accountId ? { accountId } : {} })) as R;

beforeAll(async () => {
  await import('../../src/resolvers');
  // An active configuration in which STRANGER has no role.
  const { createNexaWorkTemplate } = await import('../../src/platform/configuration/templates/nexawork');
  const draft = createNexaWorkTemplate({ adminAccountId: ADMIN });
  expect(await call('config.saveDraft', { draft }, ADMIN)).toMatchObject({ ok: true });
  expect(await call('config.activate', { expectedVersion: 0 }, ADMIN)).toMatchObject({ ok: true });
});

describe('resolver authorization sweep', () => {
  it('every resolver has a schema-valid payload in this test', () => {
    expect(Object.keys(PAYLOADS).sort()).toEqual([...shared.defs.keys()].sort());
    expect(Object.keys(PAYLOADS).sort()).toEqual(Object.keys(RESOLVER_INPUTS).sort());
    for (const [name, payload] of Object.entries(PAYLOADS)) {
      const r = RESOLVER_INPUTS[name as ResolverName].safeParse(payload);
      expect(r.success, `${name}: ${JSON.stringify(r.error?.issues)}`).toBe(true);
    }
  });

  it.each(Object.keys(PAYLOADS))('%s refuses an unauthenticated caller', async (name) => {
    expect(await call(name, PAYLOADS[name as ResolverName])).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHENTICATED' },
    });
  });

  it.each(Object.keys(PAYLOADS).filter((n) => !OPEN_TO_ANY_AUTHENTICATED.includes(n as ResolverName)))(
    '%s refuses a signed-in user without an IncidentBridge role',
    async (name) => {
      expect(await call(name, PAYLOADS[name as ResolverName], STRANGER)).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
    },
  );

  it('an actor id in the payload is rejected by the strict schemas, never used', async () => {
    expect(await call('incident.list', { accountId: ADMIN }, STRANGER)).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    });
  });

  it('me.get tells a role-less user who they are, and nothing else', async () => {
    const r = (await call('me.get', {}, STRANGER)) as R & { data: { roles: string[] } };
    expect(r).toMatchObject({ ok: true, data: { accountId: STRANGER, roles: [] } });
  });
});
