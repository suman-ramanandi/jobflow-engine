import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';
import { Page } from './page';

const RAW_RESPONSE = 'jobflow:raw-response';

/** Skip the { data } envelope, e.g. for the Prometheus text endpoint. */
export const RawResponse = () => SetMetadata(RAW_RESPONSE, true);

@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const raw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (raw || context.getType() !== 'http') return next.handle();

    return next.handle().pipe(
      map((result: unknown) => {
        if (result instanceof Page) return { data: result.items, meta: result.meta };
        return { data: result ?? null };
      }),
    );
  }
}
