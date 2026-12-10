import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, map } from 'rxjs';
import type { Page } from './models';

type Params = Record<string, string | number | boolean | string[] | null | undefined>;

const BASE = '/api/v1';

/** Thin wrapper around HttpClient that unwraps the API's `{ data }` envelope. */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  get<T>(path: string, params?: Params): Promise<T> {
    return firstValueFrom(
      this.http
        .get<{ data: T }>(BASE + path, { params: toParams(params) })
        .pipe(map((r) => r.data)),
    );
  }

  page<T>(path: string, params?: Params): Promise<Page<T>> {
    return firstValueFrom(this.http.get<Page<T>>(BASE + path, { params: toParams(params) }));
  }

  post<T>(path: string, body: unknown = {}): Promise<T> {
    return firstValueFrom(this.http.post<{ data: T }>(BASE + path, body).pipe(map((r) => r?.data)));
  }

  patch<T>(path: string, body: unknown): Promise<T> {
    return firstValueFrom(this.http.patch<{ data: T }>(BASE + path, body).pipe(map((r) => r.data)));
  }

  delete(path: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(BASE + path));
  }
}

function toParams(params: Params | undefined): HttpParams {
  let result = new HttpParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length) result = result.set(key, value.join(','));
    } else {
      result = result.set(key, String(value));
    }
  }
  return result;
}

/** Best-effort human message from an HttpErrorResponse or anything else thrown. */
export function errorMessage(err: unknown): string {
  const body = (err as { error?: { error?: { message?: string; details?: string[] } } })?.error
    ?.error;
  if (body?.details?.length) return `${body.message}: ${body.details.join('; ')}`;
  if (body?.message) return body.message;
  if ((err as { status?: number })?.status === 0) return 'Cannot reach the JobFlow API';
  return err instanceof Error ? err.message : 'Something went wrong';
}
