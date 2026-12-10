import { Component, inject, signal, type OnInit } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { AuthLayout } from './auth-layout';

interface InvitationPreview {
  organizationName: string;
  email: string;
  role: string;
  expiresAt: string;
}

/** Landing page for the link in an invitation email. Works signed in or out. */
@Component({
  selector: 'app-invite',
  imports: [RouterLink, AuthLayout],
  template: `
    <app-auth-layout title="You're invited">
      @if (invitation(); as inv) {
        <p class="text-sm">
          Join <strong>{{ inv.organizationName }}</strong> as
          <strong>{{ inv.role.toLowerCase() }}</strong>.
        </p>
        <p class="muted mt-1 text-xs">Sent to {{ inv.email }}.</p>

        @if (error()) {
          <p class="mt-4 text-sm text-red-600 dark:text-red-400">{{ error() }}</p>
        }

        @if (signedInAs(); as email) {
          @if (email === inv.email) {
            <button class="btn-primary mt-6 w-full" (click)="accept()" [disabled]="busy()">
              {{ busy() ? 'Joining…' : 'Accept invitation' }}
            </button>
          } @else {
            <p class="mt-6 text-sm">
              You're signed in as {{ email }}. Sign out and sign in as {{ inv.email }} to accept.
            </p>
            <button class="btn-secondary mt-3 w-full" (click)="signOut()">Sign out</button>
          }
        } @else {
          <div class="mt-6 space-y-2">
            <a
              class="btn-primary w-full"
              routerLink="/register"
              [queryParams]="{ next: here, email: inv.email }"
              >Create an account</a
            >
            <a class="btn-secondary w-full" routerLink="/login" [queryParams]="{ next: here }"
              >I already have an account</a
            >
          </div>
        }
      } @else if (error()) {
        <p class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error() }}</p>
        <a class="btn-secondary mt-6 w-full" routerLink="/">Go to JobFlow</a>
      } @else {
        <p class="muted text-sm">Checking your invitation…</p>
      }
    </app-auth-layout>
  `,
})
export class Invite implements OnInit {
  private readonly api = inject(Api);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly token = inject(ActivatedRoute).snapshot.paramMap.get('token') ?? '';

  protected readonly here = `/invite/${this.token}`;
  protected readonly invitation = signal<InvitationPreview | null>(null);
  protected readonly signedInAs = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  async ngOnInit(): Promise<void> {
    try {
      this.invitation.set(await this.api.get<InvitationPreview>(`/invitations/${this.token}`));
    } catch (err) {
      this.error.set(errorMessage(err));
      return;
    }
    if (await this.auth.restore()) {
      if (!this.auth.me()) await this.auth.loadMe();
      this.signedInAs.set(this.auth.me()?.user.email ?? null);
    }
  }

  protected async accept(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const { organizationId } = await this.api.post<{ organizationId: string }>(
        `/invitations/${this.token}/accept`,
      );
      await this.auth.switchOrganization(organizationId);
    } catch (err) {
      this.error.set(errorMessage(err));
      this.busy.set(false);
    }
  }

  protected async signOut(): Promise<void> {
    await this.auth.logout();
    this.signedInAs.set(null);
    await this.router.navigateByUrl(this.here);
  }
}
