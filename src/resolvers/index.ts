/**
 * Custom UI resolvers. Thin entry points that:
 * 1) validate the payload with a strict schema,
 * 2) build the ActorContext from the Forge invocation context (never from the payload),
 * 3) call the application service,
 * 4) return a Result envelope without leaking internal errors.
 */
import Resolver from '@forge/resolver';
import { RESOLVER_INPUTS, type MeView, type ResolverInput, type ResolverName } from '../contracts/resolvers';
import { createAppServices, type AppServices } from '../integrations/forge/composition';
import { log } from '../integrations/forge/log';
import { runStorageSelfTest } from '../integrations/forge/self-test';
import { ForgeTeamworkGraphGateway } from '../integrations/forge/teamwork-graph';
import { assertAuthorized } from '../platform/authorization/authorize';
import { resolveActor } from '../platform/authorization/resolve-actor';
import type { ActorContext } from '../platform/authorization/roles';
import { createNexaWorkTemplate } from '../platform/configuration/templates/nexawork';
import { AppError, fail, ok, toErrorDetail, type Result } from '../shared/result';
import { toFilters } from '../contracts/dashboard';

/** Platform-provided invocation context (never the payload). */
interface PlatformContext {
  cloudId?: string;
}

type Handler<N extends ResolverName> = (
  input: ResolverInput<N>,
  actor: ActorContext,
  svc: AppServices,
  platform: PlatformContext,
) => Promise<unknown>;

const resolver = new Resolver();

function define<N extends ResolverName>(name: N, handler: Handler<N>): void {
  resolver.define(name, async ({ payload, context }): Promise<Result<unknown>> => {
    const started = Date.now();
    const parsed = RESOLVER_INPUTS[name].safeParse(payload ?? {});
    if (!parsed.success) {
      return fail(
        'VALIDATION_ERROR',
        'Invalid request.',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      );
    }
    try {
      const svc = createAppServices();
      const accountId = typeof context?.accountId === 'string' ? context.accountId : undefined;
      const actor = await resolveActor(accountId, svc.config, svc.identity);
      const cloudId = typeof context?.cloudId === 'string' ? context.cloudId : undefined;
      const data = await handler(parsed.data as ResolverInput<N>, actor, svc, cloudId ? { cloudId } : {});
      log('resolver ok', { action: name, durationMs: Date.now() - started });
      return ok(data);
    } catch (err) {
      const detail = toErrorDetail(err);
      log('resolver error', {
        action: name,
        code: detail.code,
        error: err instanceof AppError ? `${err.message} [${err.reasons.join('; ')}]` : String(err),
      });
      return { ok: false, error: detail };
    }
  });
}

define('me.get', async (_input, actor, svc): Promise<MeView> => {
  const active = await svc.config.getActive();
  return {
    accountId: actor.accountId,
    roles: [...actor.roles],
    teamIds: [...actor.teamIds],
    isJiraAdmin: actor.isJiraAdmin,
    bootstrap: actor.bootstrap,
    configVersion: active?.version ?? 0,
    demoMode: active?.config.organization.demoMode ?? false,
  };
});

define('config.getDraft', (_i, actor, svc) => svc.config.getDraft(actor));
define('config.saveDraft', (input, actor, svc) =>
  svc.config.saveDraft(actor, input.draft, input.baseVersion),
);
define('config.discardDraft', async (_i, actor, svc) => {
  await svc.config.discardDraft(actor);
  return { discarded: true };
});
define('config.validate', (_i, actor, svc) => svc.config.validateDraft(actor));
define('config.activate', (input, actor, svc) => svc.config.activate(actor, input.expectedVersion));

define('config.loadTemplate', async (_input, actor) => {
  assertAuthorized(actor, 'config.read');
  // Returns an editable draft only. The admin still saves, validates and activates it explicitly.
  return { draft: createNexaWorkTemplate({ adminAccountId: actor.accountId }) };
});
define('demo.seedHistory', (_i, actor, svc) => svc.demo.seedHistory(actor));
define('demo.runScenario', (i, actor, svc) => svc.demo.runScenario(actor, i.scenario));
define('dashboard.get', (i, actor, svc) => svc.reporting.dashboard(actor, toFilters(i)));
define('demo.listScenarios', (_i, actor, svc) => svc.demo.listScenarios(actor));
define('demo.reset', (_i, actor, svc) => svc.demo.reset(actor));
define('config.getRoles', (_i, actor, svc) => svc.config.getRoles(actor));
define('config.setRoles', (i, actor, svc) =>
  svc.config.setRoleAssignments(actor, i.assignments, i.expectedVersion),
);

// ---------- ReleaseGuard ----------
define('release.formOptions', (_i, actor, svc) => svc.releases.formOptions(actor));
define('release.list', (i, actor, svc) =>
  svc.releases.list(actor, {
    limit: i.limit,
    ...(i.status ? { status: i.status } : {}),
    ...(i.cursor ? { cursor: i.cursor } : {}),
  }),
);
define('release.get', (i, actor, svc) => svc.releases.get(actor, i.releaseId));
define('release.timeline', (i, actor, svc) => svc.releases.timeline(actor, i.releaseId));
define('release.create', (i, actor, svc) => svc.releases.create(actor, i));
define('release.addEvidence', (i, actor, svc) =>
  svc.releases.addEvidence(actor, i.releaseId, i.expectedVersion, i.evidence),
);
define('release.submitForAssessment', (i, actor, svc) =>
  svc.releases.submitForAssessment(actor, i.releaseId, i.expectedVersion),
);
define('release.approve', (i, actor, svc) => svc.releases.approve(actor, i.releaseId, i.expectedVersion));
define('release.reject', (i, actor, svc) =>
  svc.releases.reject(actor, i.releaseId, i.expectedVersion, i.reason),
);
define('release.cancel', (i, actor, svc) =>
  svc.releases.cancel(actor, i.releaseId, i.expectedVersion, i.reason),
);

define('release.deployments', async (i, actor, svc) => {
  assertAuthorized(actor, 'release.get');
  return svc.incidents.deploymentsForRelease(i.releaseId);
});

// ---------- Incident Intelligence ----------
define('incident.formOptions', (_i, actor, svc) => svc.incidents.formOptions(actor));
define('incident.list', (i, actor, svc) =>
  svc.incidents.list(actor, {
    openOnly: i.openOnly,
    limit: i.limit,
    ...(i.status ? { status: i.status } : {}),
    ...(i.cursor ? { cursor: i.cursor } : {}),
  }),
);
define('incident.get', (i, actor, svc) => svc.incidents.get(actor, i.incidentId));
define('incident.timeline', (i, actor, svc) => svc.incidents.timeline(actor, i.incidentId));
define('incident.declare', (i, actor, svc) => svc.incidents.declare(actor, i));
define('incident.triage', (i, actor, svc) =>
  svc.incidents.triage(actor, i.incidentId, i.expectedVersion, i.severity, i.commanderAccountId),
);
define('incident.startInvestigation', (i, actor, svc) =>
  svc.incidents.startInvestigation(actor, i.incidentId, i.expectedVersion),
);
define('incident.addEvidence', (i, actor, svc) =>
  svc.incidents.addEvidence(actor, i.incidentId, i.expectedVersion, i.evidence),
);
define('incident.decideCause', (i, actor, svc) =>
  svc.incidents.decideCause(actor, i.incidentId, i.expectedVersion, i.causeId, i.decision, i.note),
);
define('incident.dismiss', (i, actor, svc) =>
  svc.incidents.dismiss(actor, i.incidentId, i.expectedVersion, i.reason),
);

// ---------- Team Orchestrator ----------
define('incident.tasks', (i, actor, svc) => svc.orchestration.listForIncident(actor, i.incidentId));
define('incident.syncTasks', (i, actor, svc) => svc.orchestration.syncIncident(actor, i.incidentId));

// ---------- Mitigation ----------
define('mitigation.list', (i, actor, svc) => svc.mitigations.listForIncident(actor, i.incidentId));
define('mitigation.propose', (i, actor, svc) => svc.mitigations.propose(actor, i));
define('mitigation.approve', (i, actor, svc) =>
  svc.mitigations.approve(actor, i.mitigationId, i.expectedVersion),
);
define('mitigation.reject', (i, actor, svc) =>
  svc.mitigations.reject(actor, i.mitigationId, i.expectedVersion, i.reason),
);
define('mitigation.cancel', (i, actor, svc) =>
  svc.mitigations.cancel(actor, i.mitigationId, i.expectedVersion, i.reason),
);
define('mitigation.startExecution', (i, actor, svc) =>
  svc.mitigations.startExecution(actor, i.mitigationId, i.expectedVersion),
);
define('mitigation.recordExecution', (i, actor, svc) =>
  svc.mitigations.recordExecution(actor, i.mitigationId, i.expectedVersion, i.outcome, i.summary),
);

// ---------- RecoveryGuard ----------
define('incident.skipMitigation', (i, actor, svc) =>
  svc.incidents.skipMitigation(actor, i.incidentId, i.expectedVersion, i.reason),
);
define('incident.submitRecoveryCheck', (i, actor, svc) =>
  svc.incidents.submitRecoveryCheck(actor, i.incidentId, i.expectedVersion, {
    checkId: i.checkId,
    outcome: i.outcome,
    summary: i.summary,
    ...(i.url ? { url: i.url } : {}),
  }),
);
define('incident.confirmRestoration', (i, actor, svc) =>
  svc.incidents.confirmRestoration(actor, i.incidentId, i.expectedVersion),
);
define('incident.close', (i, actor, svc) => svc.incidents.close(actor, i.incidentId, i.expectedVersion));
define('incident.reopen', (i, actor, svc) =>
  svc.incidents.reopen(actor, i.incidentId, i.expectedVersion, i.reason),
);

// ---------- Recovery Verification Engine ----------
define('recovery.collectTelemetry', async (i, actor, svc) => {
  const result = await svc.recovery.collect(actor, i.incidentId);
  return { result, view: await svc.incidents.get(actor, i.incidentId) };
});
define('demo.getTelemetryProfiles', (_i, actor, svc) => svc.demo.getTelemetryProfiles(actor));
define('demo.setTelemetryProfile', (i, actor, svc) =>
  svc.demo.setTelemetryProfile(actor, i.serviceId, i.profile),
);

// ---------- Incident Context Graph ----------
define('context.get', (i, actor, svc, platform) =>
  svc.context.forIncident(
    actor,
    i.incidentId,
    // Teamwork Graph is read as the current user; it is only called when the cloud id is known.
    platform.cloudId ? new ForgeTeamworkGraphGateway(platform.cloudId, actor.accountId, svc.kv) : null,
  ),
);

// ---------- IncidentMemory ----------
define('postmortem.get', (i, actor, svc) => svc.learning.get(actor, i.incidentId));
define('postmortem.generate', (i, actor, svc) => svc.learning.generateDraft(actor, i.incidentId));
define('postmortem.update', (i, actor, svc) =>
  svc.learning.update(actor, i.incidentId, i.expectedVersion, stripUndefined(i.patch)),
);
define('postmortem.publish', (i, actor, svc) => svc.learning.publish(actor, i.incidentId, i.expectedVersion));
define('policyProposal.list', (_i, actor, svc) => svc.learning.listProposals(actor));
define('policyProposal.activate', (i, actor, svc) =>
  svc.learning.activateProposal(actor, i.proposalId, i.expectedConfigVersion),
);
define('policyProposal.reject', (i, actor, svc) =>
  svc.learning.rejectProposal(actor, i.proposalId, i.reason),
);

// ---------- AuditTrail ----------
define('audit.listGlobal', (i, actor, svc) => svc.audit.listGlobal(actor, i.cursor));
define('audit.verifyChain', (i, actor, svc) => svc.audit.verify(actor, i.correlationId));

define('ops.selfTest', async (_i, actor) => {
  assertAuthorized(actor, 'ops.selfTest');
  return { checks: await runStorageSelfTest() };
});

export const handler = resolver.getDefinitions();

/** Drops keys whose value is undefined (exactOptionalPropertyTypes-friendly patches). */
function stripUndefined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
