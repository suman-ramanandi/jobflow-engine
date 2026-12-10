import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { Me, Role, Session } from './models';

const RANK: Record<Role, number> = { VIEWER: 0, DEVELOPER: 1, ADMIN: 2, OWNER: 3 };

/**
 * The access token lives only in memory. The refresh token is an httpOnly cookie the
 * page can't read, so a reload restores the session by calling /auth/refresh.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);

  readonly token = signal<string | null>(null);
  readonly me = signal<Me | null>(null);
  readonly role = computed<Role | null>(() => this.me()?.role ?? null);
  readonly organization = computed(() => {
    const me = this.me();
    return me?.organizations.find((o) => o.id === me.organizationId) ?? null;
  });

  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshing?: Promise<boolean>;
  private restoring?: Promise<boolean>;

  can(minimum: Role): boolean {
    const role = this.role();
    return role !== null && RANK[role] >= RANK[minimum];
  }

  /** Called once by the route guard: try to resume a session from the refresh cookie. */
  restore(): Promise<boolean> {
    if (this.token()) return Promise.resolve(true);
    this.restoring ??= this.refresh().finally(() => (this.restoring = undefined));
    return this.restoring;
  }

  async login(email: string, password: string): Promise<void> {
    await this.start(this.http.post<{ data: Session }>('/api/v1/auth/login', { email, password }));
  }

  async register(input: {
    email: string;
    password: string;
    name: string;
    organizationName?: string;
  }): Promise<void> {
    await this.start(this.http.post<{ data: Session }>('/api/v1/auth/register', input));
  }

  async switchOrganization(organizationId: string): Promise<void> {
    await this.start(
      this.http.post<{ data: Session }>('/api/v1/auth/switch-organization', { organizationId }),
    );
    await this.router.navigateByUrl('/');
  }

  /** Single-flight: concurrent 401s share one refresh request. */
  refresh(): Promise<boolean> {
    this.refreshing ??= firstValueFrom(
      this.http.post<{ data: Session }>('/api/v1/auth/refresh', {}),
    )
      .then(async (res) => {
        this.apply(res.data);
        await this.loadMe();
        return true;
      })
      .catch(() => {
        this.clear();
        return false;
      })
      .finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/v1/auth/logout', {}));
    } finally {
      this.clear();
      await this.router.navigateByUrl('/login');
    }
  }

  async loadMe(): Promise<void> {
    const res = await firstValueFrom(this.http.get<{ data: Me }>('/api/v1/auth/me'));
    this.me.set(res.data);
  }

  private async start(request: ReturnType<HttpClient['post']>): Promise<void> {
    const res = (await firstValueFrom(request)) as { data: Session };
    this.apply(res.data);
    await this.loadMe();
  }

  private apply(session: Session): void {
    this.token.set(session.accessToken);
    clearTimeout(this.refreshTimer);
    // Refresh a minute before expiry so requests never carry a stale token.
    const inMs = Math.max(10_000, (session.expiresIn - 60) * 1000);
    this.refreshTimer = setTimeout(() => void this.refresh(), inMs);
  }

  private clear(): void {
    clearTimeout(this.refreshTimer);
    this.token.set(null);
    this.me.set(null);
  }
}
