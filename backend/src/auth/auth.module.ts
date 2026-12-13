import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigService, ConfigModule } from '@nestjs/config';
import { jwtSecret } from '../config/runtime-config';
import { playReviewIssuer } from './play-review-accounts';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './jwt.strategy';
import { OtpService } from './otp/otp.service';
import { Fast2SmsOtpProvider } from './otp/providers/fast2sms.provider';
import { Msg91OtpProvider } from './otp/providers/msg91.provider';
import { DevMockOtpProvider } from './otp/providers/dev-mock.provider';
import { DiOtpProvider } from './otp/providers/diotp.provider';
import { AccountDeletionService } from './account-deletion.service';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => ({
        secret: jwtSecret(configService.get<string>('JWT_SECRET')),
        signOptions: {
          expiresIn: '7d',
          ...(configService.get('PLAY_REVIEW_MODE') === 'true' ? { issuer: playReviewIssuer } : {}),
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AccountDeletionService,
    JwtStrategy,
    OtpService,
    Fast2SmsOtpProvider,
    Msg91OtpProvider,
    DevMockOtpProvider,
    DiOtpProvider,
  ],
  exports: [AuthService, OtpService],
})
export class AuthModule {}

