import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { finalize, type Observable } from 'rxjs';
import { PrometheusService } from './prometheus.service';

@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  constructor(private readonly prometheus: PrometheusService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    // Label by route pattern, not the raw URL, to keep cardinality bounded.
    const end = this.prometheus.httpDuration.startTimer({
      method: req.method,
      route: req.route?.path ?? 'unknown',
    });
    return next.handle().pipe(finalize(() => end({ status: String(res.statusCode) })));
  }
}
