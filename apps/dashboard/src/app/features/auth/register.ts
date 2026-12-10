import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { AuthLayout } from './auth-layout';

@Component({
  selector: 'app-register',
  imports: [FormsModule, RouterLink, AuthLayout],
  template: `
    <app-auth-layout title="Create your account">
      <form class="space-y-4" (ngSubmit)="submit()" #form="ngForm">
        <div>
          <label class="label" for="name">Your name</label>
          <input
            id="name"
            class="input"
            name="name"
            [(ngModel)]="name"
            required
            maxlength="100"
            autocomplete="name"
          />
        </div>
        <div>
          <label class="label" for="email">Work email</label>
          <input
            id="email"
            class="input"
            type="email"
            name="email"
            [(ngModel)]="email"
            required
            autocomplete="email"
          />
        </div>
        <div>
          <label class="label" for="password">Password</label>
          <input
            id="password"
            class="input"
            type="password"
            name="password"
            [(ngModel)]="password"
            required
            minlength="10"
            autocomplete="new-password"
          />
          <p class="muted mt-1 text-xs">At least 10 characters.</p>
        </div>
        <div>
          <label class="label" for="org"
            >Organization name <span class="muted">(optional)</span></label
          >
          <input id="org" class="input" name="org" [(ngModel)]="organizationName" maxlength="100" />
        </div>
        @if (error()) {
          <p class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error() }}</p>
        }
        <button class="btn-primary w-full" type="submit" [disabled]="busy() || form.invalid">
          {{ busy() ? 'Creating…' : 'Create account' }}
        </button>
      </form>
      <p class="muted mt-6 text-center text-sm">
        Already have an account?
        <a
          routerLink="/login"
          queryParamsHandling="preserve"
          class="font-medium text-indigo-600 dark:text-indigo-400"
          >Sign in</a
        >
      </p>
    </app-auth-layout>
  `,
})
export class Register {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected name = '';
  // Prefilled when coming from an invitation, which only works for that address.
  protected email = this.route.snapshot.queryParamMap.get('email') ?? '';
  protected password = '';
  protected organizationName = '';
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.register({
        name: this.name,
        email: this.email,
        password: this.password,
        organizationName: this.organizationName || undefined,
      });
      await this.router.navigateByUrl(
        this.route.snapshot.queryParamMap.get('next') ?? '/applications',
      );
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
