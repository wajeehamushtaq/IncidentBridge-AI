import { describe, expect, it } from 'vitest';
import { assertMayAttempt, authorize, type Action } from '../../../../src/platform/authorization/authorize';
import { PERMISSIONS, type PermissionRule } from '../../../../src/platform/authorization/permissions';
import { ROLES, type ActorContext, type Role } from '../../../../src/platform/authorization/roles';

const actor = (roles: Role[], extra: Partial<ActorContext> = {}): ActorContext => ({
  accountId: 'acc-1',
  roles: new Set(roles),
  teamIds: [],
  isJiraAdmin: false,
  bootstrap: false,
  ...extra,
});

describe('authorize: default deny', () => {
  it('denies an action that is not in the permission matrix', () => {
    const d = authorize(actor(['ADMIN']), 'unknown.action' as Action);
    expect(d.allowed).toBe(false);
    expect(d.reasons[0]).toMatch(/not defined/);
  });

  it('denies an actor without an accountId (unauthenticated)', () => {
    const d = authorize(actor(['ADMIN'], { accountId: '' }), 'me.get');
    expect(d).toEqual({
      allowed: false,
      code: 'UNAUTHENTICATED',
      reasons: ['No authenticated Atlassian account.'],
    });
  });

  it('denies roles not listed for the action', () => {
    // QA may approve when the policy requires it (release.md), but DEVELOPER never approves releases.
    const d = authorize(actor(['DEVELOPER']), 'release.approve', { createdBy: 'someone-else' });
    expect(d).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
  });
});

describe('authorize: any-authenticated actions', () => {
  it('lets any signed-in user read their own identity', () => {
    expect(authorize(actor([]), 'me.get').allowed).toBe(true);
  });
});

describe('authorize: separation of duties (SoD)', () => {
  it('denies an approver who created the release (R3)', () => {
    const d = authorize(actor(['RELEASE_MANAGER']), 'release.approve', { createdBy: 'acc-1' });
    expect(d.allowed).toBe(false);
    expect(d.reasons).toContain('Separation of duties: you cannot approve your own request.');
  });

  it('allows a different release manager', () => {
    expect(authorize(actor(['RELEASE_MANAGER']), 'release.approve', { createdBy: 'acc-2' }).allowed).toBe(
      true,
    );
  });

  it('denies a mitigation proposer approving their own proposal (M1)', () => {
    expect(
      authorize(actor(['INCIDENT_COMMANDER']), 'mitigation.approve', { createdBy: 'acc-1' }).allowed,
    ).toBe(false);
  });

  it('fails closed when the SoD predicate has no resource to check', () => {
    const d = authorize(actor(['RELEASE_MANAGER']), 'release.approve');
    expect(d.allowed).toBe(false);
    expect(d.reasons[0]).toMatch(/resource/);
  });
});

describe('authorize: service ownership predicate', () => {
  it('allows the owner of every affected service to confirm', () => {
    const d = authorize(actor(['DEVELOPER']), 'recovery.confirmOwnerCheck', {
      serviceOwnerIds: { booking: ['acc-1'] },
      serviceIds: ['booking'],
    });
    expect(d.allowed).toBe(true);
  });

  it('denies a user who does not own the service', () => {
    const d = authorize(actor(['DEVELOPER']), 'recovery.confirmOwnerCheck', {
      serviceOwnerIds: { booking: ['acc-9'] },
      serviceIds: ['booking'],
    });
    expect(d.allowed).toBe(false);
    expect(d.reasons[0]).toMatch(/owner/);
  });

  it('denies when the resource lists no services', () => {
    expect(
      authorize(actor(['DEVELOPER']), 'recovery.confirmOwnerCheck', { serviceOwnerIds: {}, serviceIds: [] })
        .allowed,
    ).toBe(false);
  });
});

describe('authorize: configuration administration and bootstrap', () => {
  it('lets a Jira admin manage configuration during bootstrap (no active config yet)', () => {
    expect(authorize(actor([], { isJiraAdmin: true, bootstrap: true }), 'config.activate').allowed).toBe(
      true,
    );
  });

  it('denies a non-Jira-admin during bootstrap', () => {
    expect(authorize(actor([], { bootstrap: true }), 'config.activate').allowed).toBe(false);
  });

  it('after bootstrap, activation requires the ADMIN role AND Jira admin', () => {
    expect(authorize(actor(['ADMIN'], { isJiraAdmin: true }), 'config.activate').allowed).toBe(true);
    const notJiraAdmin = authorize(actor(['ADMIN']), 'config.activate');
    expect(notJiraAdmin.allowed).toBe(false);
    expect(notJiraAdmin.reasons).toContain('Requires Jira administrator permission.');
    expect(authorize(actor([], { isJiraAdmin: true }), 'config.activate').allowed).toBe(false);
  });

  it('an ADMIN may read and edit the draft without being a Jira admin', () => {
    expect(authorize(actor(['ADMIN']), 'config.saveDraft').allowed).toBe(true);
  });

  it('bootstrap does not grant non-config actions', () => {
    expect(authorize(actor([], { isJiraAdmin: true, bootstrap: true }), 'release.create').allowed).toBe(
      false,
    );
  });
});

describe('permission matrix integrity', () => {
  it('only references known roles', () => {
    for (const [action, rule] of Object.entries(PERMISSIONS)) {
      if (rule.roles === 'ANY_AUTHENTICATED') continue;
      for (const r of rule.roles) expect(ROLES, `${action} -> ${r}`).toContain(r);
    }
  });

  it('never grants approval-type actions to VIEWER', () => {
    for (const [action, rule] of Object.entries(PERMISSIONS)) {
      if (/approve|activate|confirm/.test(action) && rule.roles !== 'ANY_AUTHENTICATED') {
        expect(rule.roles, action).not.toContain('VIEWER');
      }
    }
  });

  it('every approve action enforces separation of duties', () => {
    for (const [action, rule] of Object.entries(PERMISSIONS as Record<string, PermissionRule>)) {
      if (action.endsWith('.approve')) expect(rule.predicates ?? [], action).toContain('notCreator');
    }
  });
});

describe('assertMayAttempt: role-only pre-check before loading the target', () => {
  it('refuses callers without a suitable role (FORBIDDEN) or without identity (UNAUTHENTICATED)', () => {
    expect(() => assertMayAttempt(actor([]), 'release.approve')).toThrow(/Not permitted/);
    expect(() =>
      assertMayAttempt(actor(['RELEASE_MANAGER'], { accountId: '' }), 'release.approve'),
    ).toThrowError(expect.objectContaining({ code: 'UNAUTHENTICATED' }));
    expect(() => assertMayAttempt(actor(['ADMIN']), 'unknown.action' as Action)).toThrowError(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });

  it('lets a suitable role through even though object predicates (SoD) are not yet checkable', () => {
    expect(() => assertMayAttempt(actor(['RELEASE_MANAGER']), 'release.approve')).not.toThrow();
    expect(authorize(actor(['RELEASE_MANAGER']), 'release.approve').allowed).toBe(false);
  });

  it('honours the Jira-admin bootstrap exactly like authorize', () => {
    const boot = actor([], { bootstrap: true, isJiraAdmin: true });
    for (const [action, rule] of Object.entries(PERMISSIONS) as [Action, PermissionRule][]) {
      const roleOk = rule.roles === 'ANY_AUTHENTICATED' || rule.allowJiraAdminBootstrap === true;
      if (roleOk) expect(() => assertMayAttempt(boot, action), action).not.toThrow();
      else expect(() => assertMayAttempt(boot, action), action).toThrow();
    }
  });
});
