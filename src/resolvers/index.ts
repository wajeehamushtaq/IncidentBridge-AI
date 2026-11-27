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
import { assertAuthorized } from '../platform/authorization/authorize';
import { resolveActor } from '../platform/authorization/resolve-actor';
import type { ActorContext } from '../platform/authorization/roles';
import { AppError, fail, ok, toErrorDetail, type Result } from '../shared/result';

type Handler<N extends ResolverName> = (
  input: ResolverInput<N>,
  actor: ActorContext,
  svc: AppServices,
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
      const data = await handler(parsed.data as ResolverInput<N>, actor, svc);
      log('resolver ok', { action: name, durationMs: Date.now() - started });
      return ok(data);
    } catch (err) {
      const detail = toErrorDetail(err);
      log('resolver error', {
        action: name,
        code: detail.code,
        error: err instanceof AppError ? err.message : String(err),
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
define('config.saveDraft', (input, actor, svc) => svc.config.saveDraft(actor, input.draft));
define('config.validate', (_i, actor, svc) => svc.config.validateDraft(actor));
define('config.activate', (input, actor, svc) => svc.config.activate(actor, input.expectedVersion));

define('ops.selfTest', async (_i, actor) => {
  assertAuthorized(actor, 'ops.selfTest');
  return { checks: await runStorageSelfTest() };
});

export const handler = resolver.getDefinitions();
