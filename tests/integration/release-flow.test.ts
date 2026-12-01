import { beforeEach, describe, expect, it } from 'vitest';
import type { ReleaseCreateInput } from '../../src/contracts/release';
import {
  FixedClock,
  InMemoryHistory,
  InMemoryJiraLookup,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { ReleaseService } from '../../src/modules/release/application/release-service';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';

const ADMIN = 'admin-1';
const DEV = 'dev-1';
const QA = 'qa-1';
const RM = 'rm-1';
const EM = 'em-1';
const OUTSIDER = 'viewer-1';

let store: InMemoryTransactionalStore;
let publisher: RecordingPublisher;
let history: InMemoryHistory;
let jira: InMemoryJiraLookup;
let clock: FixedClock;
let configSvc: ConfigurationService;
let svc: ReleaseService;

const identity = { isJiraAdmin: async (id: string) => id === ADMIN };
const actor = (id: string) => resolveActor(id, configSvc, identity);

beforeEach(async () => {
  clock = new FixedClock();
  const ids = new SequentialIds();
  store = new InMemoryTransactionalStore();
  publisher = new RecordingPublisher();
  history = new InMemoryHistory();
  jira = new InMemoryJiraLookup();
  jira.issues.set('NEX-12', { key: 'NEX-12', summary: 'Tune pool', status: 'Done' });
  const kv = new InMemoryKeyValueStore(clock);
  configSvc = new ConfigurationService({ store, kv, publisher, clock, ids });
  const cfg = createNexaWorkTemplate({ adminAccountId: ADMIN });
  cfg.roleAssignments.push(
    { accountId: DEV, roles: ['DEVELOPER'] },
    { accountId: QA, roles: ['QA'] },
    { accountId: RM, roles: ['RELEASE_MANAGER'] },
    { accountId: EM, roles: ['ENG_MANAGER'] },
    { accountId: OUTSIDER, roles: ['VIEWER'] },
  );
  const admin = await actor(ADMIN);
  expect((await configSvc.saveDraft(admin, cfg)).errors).toEqual([]);
  await configSvc.activate(admin, 0);

  svc = new ReleaseService({
    runner: new CommandRunner({ store, publisher, clock, ids }),
    store,
    query: store,
    config: configSvc,
    jira,
    history,
    clock,
    ids,
  });
});

const scenario1Input: ReleaseCreateInput = {
  name: 'Booking API 2.4 - connection handling',
  description: 'Changes pool sizing and connection retry behaviour.',
  serviceIds: ['booking-api'],
  jiraIssueKeys: ['NEX-12'],
  tags: ['db-connection'],
  changeProfile: {
    complexity: 'MEDIUM',
    hasDbMigration: true,
    dbMigrationReversible: true,
    requiredQaSuites: ['regression'],
  },
  plannedStart: '2026-12-03T09:00:00.000Z',
};

const seedPastIncident = () =>
  history.data.set('booking-api', {
    incidents: [
      {
        id: 'INC-2026-031',
        title: 'Booking API connection pool exhaustion',
        serviceIds: ['booking-api'],
        tags: ['db-connection'],
        occurredAt: '2026-10-14T08:00:00.000Z',
        severity: 'P1',
      },
    ],
    preventionActions: [
      { id: 'PA-7', title: 'Load-test pool limits before release', serviceId: 'booking-api', status: 'OPEN' },
    ],
  });

describe('Scenario 1: prevented release (closed loop)', () => {
  it('blocks on historical recurrence and missing load test; becomes approvable after evidence and approvals', async () => {
    seedPastIncident();
    const dev = await actor(DEV);
    let view = await svc.create(dev, scenario1Input);
    expect(view.release).toMatchObject({ status: 'DRAFT', version: 1, jiraIssues: [{ key: 'NEX-12' }] });

    view = await svc.addEvidence(dev, view.release.id, 1, {
      kind: 'ROLLBACK_PLAN',
      outcome: 'PASSED',
      summary: 'Rollback rehearsed in staging',
    });
    view = await svc.submitForAssessment(dev, view.release.id, view.release.version);

    const a = view.release.assessment!;
    expect(view.release.status).toBe('BLOCKED');
    expect(a.decision).toBe('BLOCKED');
    expect(a.historicalWarnings[0]).toMatchObject({ incidentId: 'INC-2026-031' });
    expect(a.gateResults.filter((g) => g.status === 'UNKNOWN').map((g) => g.gateId)).toEqual([
      'g1-load-test-for-db-migration',
      'g2-recurrence-prevention',
    ]);
    expect(a.factors.find((f) => f.key === 'qa_coverage')?.status).toBe('UNKNOWN');
    expect(view.allowedActions).not.toContain('approve');

    // QA provides load test + regression; the engineering manager accepts the residual recurrence risk.
    const qa = await actor(QA);
    view = await svc.addEvidence(qa, view.release.id, view.release.version, {
      kind: 'LOAD_TEST',
      outcome: 'PASSED',
      summary: '2x peak load for 30 min, pool saturation 61%',
    });
    expect(view.release.status).toBe('BLOCKED'); // G2 still open
    view = await svc.addEvidence(qa, view.release.id, view.release.version, {
      kind: 'QA_RESULT',
      outcome: 'PASSED',
      suiteId: 'regression',
      summary: 'Regression 412/412',
    });
    // Only an engineering manager (not the creator) may accept residual risk (spec G2).
    const rm = await actor(RM);
    await expect(
      svc.addEvidence(rm, view.release.id, view.release.version, {
        kind: 'RISK_ACCEPTANCE',
        outcome: 'PASSED',
        summary: 'Trying to accept risk as RM',
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      reasons: ['RISK_ACCEPTANCE evidence requires one of: ENG_MANAGER.'],
    });
    expect(store.audit.at(-1)).toMatchObject({ action: 'release.addEvidence', outcome: 'DENIED' });
    const em = await actor(EM);
    view = await svc.addEvidence(em, view.release.id, view.release.version, {
      kind: 'RISK_ACCEPTANCE',
      outcome: 'PASSED',
      summary: 'Accepting risk: PA-7 covered by this load test; closing PA-7 after release.',
    });
    expect(view.release.status).toBe('AWAITING_APPROVAL');
    expect(view.release.assessment?.decision).toBe('ELIGIBLE');

    // The band decides the required approvers. Approval must come from people other than the creator.
    const required = view.requiredApprovalRoles;
    expect(required).toContain('RELEASE_MANAGER');
    view = await svc.approve(rm, view.release.id, view.release.version);
    if (required.includes('ENG_MANAGER')) {
      expect(view.release.status).toBe('AWAITING_APPROVAL');
      view = await svc.approve(em, view.release.id, view.release.version);
    }
    expect(view.release.status).toBe('APPROVED');

    const types = [...store.outbox.values()].map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining([
        'ReleaseCandidateCreated',
        'ReleaseRiskAssessed',
        'ReleaseBlocked',
        'ReleaseApprovalRequested',
        'ReleaseApprovalRecorded',
        'ReleaseApproved',
      ]),
    );
    const corr = store.audit.filter((x) => x.correlationId === `release:${view.release.id}`);
    expect(corr.every((x) => x.outcome === 'SUCCESS' || x.outcome === 'DENIED')).toBe(true);
    expect(corr.find((x) => x.action === 'release.approve')?.policyVersion).toBe(1);
  });

  it('without history the same release is still assessed, with recurrence UNKNOWN (never low risk)', async () => {
    history.unavailable = true;
    const dev = await actor(DEV);
    const v = await svc.create(dev, scenario1Input);
    const s = await svc.submitForAssessment(dev, v.release.id, 1);
    expect(s.release.assessment?.factors.find((f) => f.key === 'historical_recurrence')?.status).toBe(
      'UNKNOWN',
    );
  });
});

describe('Scenario 5: governance', () => {
  const readyRelease = async () => {
    const dev = await actor(DEV);
    let v = await svc.create(dev, {
      ...scenario1Input,
      tags: [],
      changeProfile: { ...scenario1Input.changeProfile, hasDbMigration: false },
    });
    v = await svc.addEvidence(dev, v.release.id, v.release.version, {
      kind: 'ROLLBACK_PLAN',
      outcome: 'PASSED',
      summary: 'ok',
    });
    v = await svc.addEvidence(dev, v.release.id, v.release.version, {
      kind: 'QA_RESULT',
      outcome: 'PASSED',
      suiteId: 'regression',
      summary: 'ok',
    });
    v = await svc.submitForAssessment(dev, v.release.id, v.release.version);
    expect(v.release.status).toBe('AWAITING_APPROVAL');
    return v;
  };

  it('a viewer cannot approve; the denial is audited and state is unchanged', async () => {
    const v = await readyRelease();
    await expect(svc.approve(await actor(OUTSIDER), v.release.id, v.release.version)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const last = store.audit.at(-1)!;
    expect(last).toMatchObject({
      action: 'release.approve',
      outcome: 'DENIED',
      actor: { accountId: OUTSIDER },
    });
    expect((await svc.get(await actor(DEV), v.release.id)).release.status).toBe('AWAITING_APPROVAL');
  });

  it('the creator holding RELEASE_MANAGER still cannot approve their own release', async () => {
    const cfg = (await configSvc.getActive())!.config;
    cfg.roleAssignments = cfg.roleAssignments.map((r) =>
      r.accountId === DEV ? { ...r, roles: ['DEVELOPER', 'RELEASE_MANAGER'] } : r,
    );
    const admin = await actor(ADMIN);
    await configSvc.saveDraft(admin, cfg);
    await configSvc.activate(admin, 1);
    const v = await readyRelease();
    await expect(svc.approve(await actor(DEV), v.release.id, v.release.version)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      reasons: ['Separation of duties: you cannot approve your own request.'],
    });
    expect(store.audit.at(-1)?.outcome).toBe('DENIED');
  });

  it('a stale expectedVersion is rejected with CONFLICT (concurrent edit)', async () => {
    const v = await readyRelease();
    await svc.addEvidence(await actor(QA), v.release.id, v.release.version, {
      kind: 'MANUAL_NOTE',
      outcome: 'INFO',
      summary: 'note',
    });
    await expect(svc.approve(await actor(RM), v.release.id, v.release.version)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('two concurrent approvals of the same version: exactly one succeeds', async () => {
    const v = await readyRelease();
    const [rm, em] = await Promise.all([actor(RM), actor(EM)]);
    const results = await Promise.allSettled([
      svc.approve(rm, v.release.id, v.release.version),
      svc.approve(em, v.release.id, v.release.version),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('linking a Jira issue the user cannot see is refused', async () => {
    await expect(
      svc.create(await actor(DEV), { ...scenario1Input, jiraIssueKeys: ['SECRET-9'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('unknown services or tags are refused; evidence text is redacted', async () => {
    const dev = await actor(DEV);
    await expect(svc.create(dev, { ...scenario1Input, serviceIds: ['nope'] })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    const v = await svc.create(dev, scenario1Input);
    const after = await svc.addEvidence(dev, v.release.id, 1, {
      kind: 'MANUAL_NOTE',
      outcome: 'INFO',
      summary: 'used password=hunter2 for the test db',
    });
    expect(after.release.evidence[0]?.summary).toBe('used [REDACTED] for the test db');
  });

  it('nothing works before configuration is activated', async () => {
    const fresh = new ReleaseService({
      runner: new CommandRunner({
        store: new InMemoryTransactionalStore(),
        publisher,
        clock,
        ids: new SequentialIds(),
      }),
      store: new InMemoryTransactionalStore(),
      query: store,
      config: { getActive: async () => undefined },
      jira,
      history,
      clock,
      ids: new SequentialIds(),
    });
    await expect(fresh.create(await actor(DEV), scenario1Input)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });
});

describe('queries', () => {
  it('lists releases newest first and filters by status', async () => {
    const dev = await actor(DEV);
    const a = await svc.create(dev, { ...scenario1Input, name: 'First release' });
    clock.advance(1000);
    await svc.create(dev, { ...scenario1Input, name: 'Second release' });
    clock.advance(1000);
    await svc.cancel(dev, a.release.id, 1, 'Superseded');
    const all = await svc.list(dev, { limit: 10 });
    expect(all.items.map((i) => i.name)).toEqual(['First release', 'Second release']);
    const cancelled = await svc.list(dev, { status: 'CANCELLED', limit: 10 });
    expect(cancelled.items.map((i) => i.name)).toEqual(['First release']);
  });

  it('allowedActions reflect the server-side rules for the viewer', async () => {
    const dev = await actor(DEV);
    const v = await svc.create(dev, scenario1Input);
    expect(v.allowedActions).toEqual(['addEvidence', 'submitForAssessment', 'cancel']);
    const viewer = await svc.get(await actor(OUTSIDER), v.release.id);
    expect(viewer.allowedActions).toEqual([]);
  });

  it('form options expose services and tags from the active configuration', async () => {
    const o = await svc.formOptions(await actor(DEV));
    expect(o.services.map((s) => s.id)).toContain('booking-api');
    expect(o.canCreate).toBe(true);
    expect((await svc.formOptions(await actor(OUTSIDER))).canCreate).toBe(false);
  });
});
