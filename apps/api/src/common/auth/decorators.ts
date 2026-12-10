import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { MemberRole } from '@jobflow/db';
import type { Request } from 'express';
import type { Principal } from './principal';

export const IS_PUBLIC = 'jobflow:public';
export const ALLOW_API_KEY = 'jobflow:allow-api-key';
export const MIN_ROLE = 'jobflow:min-role';

export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Lets application API keys call the endpoint in addition to signed-in users. */
export const AllowApiKey = () => SetMetadata(ALLOW_API_KEY, true);

export const MinRole = (role: MemberRole) => SetMetadata(MIN_ROLE, role);

export const CurrentPrincipal = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Principal => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return req.principal as Principal;
  },
);
