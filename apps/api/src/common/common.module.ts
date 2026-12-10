import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditService } from './audit/audit.service';
import { TokenService } from './auth/token.service';

@Global()
@Module({
  imports: [JwtModule.register({})],
  providers: [AuditService, TokenService],
  exports: [AuditService, TokenService],
})
export class CommonModule {}
