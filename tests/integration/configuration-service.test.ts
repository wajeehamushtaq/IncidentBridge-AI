import { beforeEach, describe, expect, it } from 'vitest';
import {
  FixedClock,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createDefaultConfiguration } from '../../src/platform/configuration/defaults';
import type { PlatformIdentity } from '../../src/shared/ports';

const JIRA_ADMIN = 'jira-admin-1';
const OTHER = 'user-2';

let store: InMemoryTransactionalStore;
let kv: InMemoryKeyValueStore;
let publisher: RecordingPublisher;
let svc: ConfigurationService;
const identity: PlatformIdentity = { isJiraAdmin: async (id) => id === JIRA_ADMIN };

beforeEach(() => {
  const clock = new FixedClock();
  store = new InMemoryTransactionalStore();
  kv = new InMemoryKeyValueStore(clock);
  publisher = new RecordingPublisher();
  svc = new ConfigurationService({ store, kv, publisher, clock, ids: new SequentialIds() });
});

const actorFor = (id: string) => resolveActor(id, svc, identity);

describe('bootstrap (first install)', () => {
  it('a Jira admin is treated as bootstrap admin while no configuration is active', async () => {
    const a = await actorFor(JIRA_ADMIN);
    expect(a).toMatchObject({ bootstrap: true, isJiraAdmin: true });
    expect([...a.roles]).toEqual([]);
  });

  it('the draft defaults to a safe configuration naming the caller as ADMIN', async () => {
    const d = await svc.getDraft(await actorFor(JIRA_ADMIN));
    expect(d.activeVersion).toBe(0);
    expect(d.draft).toMatchObject({ roleAssignments: [{ accountId: JIRA_ADMIN, roles: ['ADMIN'] }] });
  });

  it('a Jira admin can save, validate and activate the first configuration', async () => {
    const actor = await actorFor(JIRA_ADMIN);
    const draft = createDefaultConfiguration({ adminAccountId: JIRA_ADMIN, organizationName: 'NexaWork' });
    expect((await svc.saveDraft(actor, draft)).valid).toBe(true);
    const r = await svc.activate(actor, 0);
    expect(r.version).toBe(1);

    // Event recorded in the outbox and published
    expect([...store.outbox.values()].map((e) => e.type)).toEqual(['PolicyActivated']);
    expect(publisher.published).toHaveLength(1);
    // Audit record with policy version
    expect(store.audit.at(-1)).toMatchObject({
      action: 'config.activate',
      outcome: 'SUCCESS',
      policyVersion: 1,
    });

    const after = await actorFor(JIRA_ADMIN);
    expect(after.bootstrap).toBe(false);
    expect(after.roles.has('ADMIN')).toBe(true);
  });
});

describe('authorization and auditing of denials (Scenario 5)', () => {
  it('a non-admin cannot activate; the denial is audited and nothing changes', async () => {
    const actor = await actorFor(OTHER);
    await expect(svc.activate(actor, 0)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await svc.getActive()).toBeUndefined();
    expect(store.audit.at(-1)).toMatchObject({
      action: 'config.activate',
      outcome: 'DENIED',
      actor: { type: 'user', accountId: OTHER },
    });
  });

  it('a non-admin cannot read or save the draft', async () => {
    const actor = await actorFor(OTHER);
    await expect(svc.getDraft(actor)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(svc.saveDraft(actor, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('after bootstrap, an ADMIN who is not a Jira admin cannot activate', async () => {
    const admin = await actorFor(JIRA_ADMIN);
    const cfg = createDefaultConfiguration({ adminAccountId: JIRA_ADMIN, organizationName: 'N' });
    cfg.roleAssignments.push({ accountId: OTHER, roles: ['ADMIN'] });
    await svc.saveDraft(admin, cfg);
    await svc.activate(admin, 0);

    const other = await actorFor(OTHER);
    expect(other.roles.has('ADMIN')).toBe(true);
    await expect(svc.activate(other, 1)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('validation before activation (FR-H1/H2)', () => {
  it('rejects activation of an invalid draft and keeps the active configuration', async () => {
    const actor = await actorFor(JIRA_ADMIN);
    const bad = createDefaultConfiguration({ adminAccountId: JIRA_ADMIN, organizationName: 'N' });
    bad.riskConfig.weights.business_timing = 0;
    const saved = await svc.saveDraft(actor, bad);
    expect(saved.valid).toBe(false);
    await expect(svc.activate(actor, 0)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      reasons: ['riskConfig.weights: Risk weights must sum to 100 (currently 95).'],
    });
    expect(await svc.getActive()).toBeUndefined();
    expect(store.audit.at(-1)).toMatchObject({ outcome: 'FAILED' });
  });

  it('rejects activation when no draft has been saved', async () => {
    await expect(svc.activate(await actorFor(JIRA_ADMIN), 0)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('rejects oversized drafts', async () => {
    const actor = await actorFor(JIRA_ADMIN);
    await expect(svc.saveDraft(actor, { blob: 'x'.repeat(200_000) })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('concurrency and atomicity (ADR-0004)', () => {
  const activateFresh = async () => {
    const actor = await actorFor(JIRA_ADMIN);
    await svc.saveDraft(
      actor,
      createDefaultConfiguration({ adminAccountId: JIRA_ADMIN, organizationName: 'N' }),
    );
    return actor;
  };

  it('rejects a stale expectedVersion', async () => {
    const actor = await activateFresh();
    await svc.activate(actor, 0);
    await expect(svc.activate(actor, 0)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('two concurrent activations: exactly one wins', async () => {
    const actor = await activateFresh();
    const results = await Promise.allSettled([svc.activate(actor, 0), svc.activate(actor, 0)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await svc.getActive())?.version).toBe(1);
  });

  it('a failed commit leaves no partial state (no config, no audit, no outbox)', async () => {
    const actor = await activateFresh();
    const auditBefore = store.audit.length;
    store.failNextCommit = true;
    await expect(svc.activate(actor, 0)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(await svc.getActive()).toBeUndefined();
    expect(store.outbox.size).toBe(0);
    expect(store.audit.length).toBe(auditBefore);
  });

  it('a queue failure after commit does not fail activation (outbox keeps the event)', async () => {
    const actor = await activateFresh();
    publisher.failNext = true;
    const r = await svc.activate(actor, 0);
    expect(r.version).toBe(1);
    expect(store.outbox.size).toBe(1);
    expect(publisher.published).toHaveLength(0);
  });

  it('keeps immutable history of every activated version', async () => {
    const actor = await activateFresh();
    await svc.activate(actor, 0);
    await svc.activate(actor, 1);
    expect((await store.getEntity('configuration', 'v1'))?.version).toBe(1);
    expect((await store.getEntity('configuration', 'v2'))?.version).toBe(2);
  });
});

describe('resolveActor', () => {
  it('derives roles and team membership from the active configuration only', async () => {
    const admin = await actorFor(JIRA_ADMIN);
    const cfg = createDefaultConfiguration({ adminAccountId: JIRA_ADMIN, organizationName: 'N' });
    cfg.teams = [{ id: 'qa', name: 'QA', memberAccountIds: [OTHER] }];
    cfg.roleAssignments.push({ accountId: OTHER, roles: ['QA'] });
    await svc.saveDraft(admin, cfg);
    await svc.activate(admin, 0);
    const other = await actorFor(OTHER);
    expect([...other.roles]).toEqual(['QA']);
    expect(other.teamIds).toEqual(['qa']);
    expect(other.isJiraAdmin).toBe(false);
  });

  it('rejects an empty accountId', async () => {
    await expect(actorFor('')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});

describe('forward compatibility of stored configuration', () => {
  it("a configuration stored before a field existed gets that field's defaults on read (site bug 2026-12-01)", async () => {
    const actor = await actorFor(JIRA_ADMIN);
    await svc.saveDraft(
      actor,
      createDefaultConfiguration({ adminAccountId: JIRA_ADMIN, organizationName: 'N' }),
    );
    await svc.activate(actor, 0);
    // Simulate an older stored version without severityRules/defaultSeverity/freezeWindows.
    const rec = (await store.getEntity<{ config: Record<string, unknown> }>('configuration', 'active'))!;
    const legacy = { ...rec.payload.config };
    delete legacy.severityRules;
    delete legacy.defaultSeverity;
    (legacy.riskConfig as Record<string, unknown>).freezeWindows = undefined;
    store.entities.set('configuration/active', { ...rec, payload: { ...rec.payload, config: legacy } });
    const active = await svc.getActive();
    expect(active?.config.severityRules).toEqual(
      createDefaultConfiguration({ adminAccountId: 'x', organizationName: 'x' }).severityRules,
    );
    expect(active?.config.defaultSeverity).toBe('P3');
    expect(active?.config.riskConfig.freezeWindows).toEqual([]);
  });
});
