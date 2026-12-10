import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { runInTenant } from '@jobflow/db';
import type { Request } from 'express';
import { Observable } from 'rxjs';

const CROSS_TENANT = 'jobflow:cross-tenant';

/**
 * For the few signed-in endpoints that legitimately touch another organization's rows
 * (creating an organization, accepting an invitation). They run without row-level
 * security, so they must check access themselves.
 */
export const CrossTenant = () => SetMetadata(CROSS_TENANT, true);

/** Runs each authenticated request under row-level security for its organization. */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const organizationId = context.switchToHttp().getRequest<Request>().principal?.organizationId;
    const crossTenant = this.reflector.getAllAndOverride<boolean>(CROSS_TENANT, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!organizationId || crossTenant) return next.handle();

    // Subscribe inside the context so the handler, which runs on subscription, inherits it.
    return new Observable((subscriber) =>
      runInTenant(organizationId, () => next.handle().subscribe(subscriber)),
    );
  }
}
