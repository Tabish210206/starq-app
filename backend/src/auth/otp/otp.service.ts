import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { IOtpProvider } from './otp.interface';
import { Fast2SmsOtpProvider } from './providers/fast2sms.provider';
import { Msg91OtpProvider } from './providers/msg91.provider';
import { DevMockOtpProvider } from './providers/dev-mock.provider';
import { DiOtpProvider } from './providers/diotp.provider';

type StoredOtpSession = {
  expiresAt: number;
  resendAt: number;
  attempts: number;
} & ({ hashedCode: string } | { challengeId: string });

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly sessions = new Map<string, StoredOtpSession>();
  private readonly pending = new Set<string>();
  private readonly activeProvider: IOtpProvider | DiOtpProvider;

  constructor(
    private readonly fast2SmsProvider: Fast2SmsOtpProvider,
    private readonly msg91Provider: Msg91OtpProvider,
    private readonly devMockProvider: DevMockOtpProvider,
    diOtpProvider: DiOtpProvider,
  ) {
    if (process.env.DIOTP_API_KEY?.trim()) {
      this.activeProvider = diOtpProvider;
      this.logger.log('Active OTP Provider: DIOTP');
    } else if (process.env.FAST2SMS_API_KEY) {
      this.activeProvider = this.fast2SmsProvider;
      this.logger.log('Active OTP Provider: FAST2SMS');
    } else if (process.env.MSG91_AUTH_KEY) {
      this.activeProvider = this.msg91Provider;
      this.logger.log('Active OTP Provider: MSG91');
    } else if (process.env.NODE_ENV !== 'production') {
      this.activeProvider = this.devMockProvider;
      this.logger.log('Active OTP Provider: DEV_MOCK (Development / Test only)');
    } else {
      this.activeProvider = {
        name: 'UNCONFIGURED',
        sendOtp: async () => ({
          success: false,
          error: 'Production SMS provider is not configured.',
        }),
      };
      this.logger.warn('No SMS provider configured in production environment.');
    }
  }

  private normalizePhone(phone: string): string {
    const cleaned = phone.replace(/\D/g, '').slice(-10);
    if (cleaned.length !== 10) {
      throw new BadRequestException('Please provide a valid 10-digit Indian mobile number');
    }
    return cleaned;
  }

  private hashOtp(otp: string): string {
    return crypto.createHash('sha256').update(otp).digest('hex');
  }

  async sendOtp(phone: string, purpose = 'LOGIN'): Promise<{ success: boolean; message: string; devOtp?: string }> {
    const normalized = this.normalizePhone(phone);
    return this.withPendingRequest(normalized, () => this.sendCode(normalized, purpose));
  }

  private async sendCode(phone: string, purpose: string) {
    const existing = this.sessions.get(phone);
    if (existing && Date.now() < existing.resendAt) {
      throw new BadRequestException('Please wait 60 seconds before requesting another OTP');
    }

    if (this.activeProvider instanceof DiOtpProvider) {
      const challenge = await this.activeProvider.startOtp(phone, purpose === 'REGISTER' ? 'signup' : 'login');
      this.sessions.set(phone, { ...challenge, resendAt: Date.now() + 60_000, attempts: 0 });
      return { success: true, message: 'Verification code sent successfully' };
    }

    const isDev = process.env.NODE_ENV !== 'production' && this.activeProvider.name === 'DEV_MOCK';
    const otp = isDev ? '123456' : crypto.randomInt(100000, 1000000).toString();

    const result = await this.activeProvider.sendOtp(phone, otp);
    if (!result.success) {
      throw new InternalServerErrorException(
        result.error || 'Failed to dispatch verification code via SMS provider',
      );
    }

    const sentAt = Date.now();
    this.sessions.set(phone, {
      hashedCode: this.hashOtp(otp),
      expiresAt: sentAt + 5 * 60_000,
      resendAt: sentAt + 60_000,
      attempts: 0,
    });

    return {
      success: true,
      message: 'Verification code sent successfully',
      ...(isDev ? { devOtp: otp } : {}),
    };
  }

  async verifyOtp(phone: string, code: string): Promise<boolean> {
    const normalized = this.normalizePhone(phone);
    return this.withPendingRequest(normalized, () => this.verifyCode(normalized, code.trim()));
  }

  private async verifyCode(phone: string, code: string): Promise<boolean> {
    const session = this.sessions.get(phone);

    if (!session) {
      throw new BadRequestException('No verification code requested for this number or code expired');
    }

    if (Date.now() > session.expiresAt) {
      this.sessions.delete(phone);
      throw new BadRequestException('Verification code has expired. Please request a new one');
    }

    if (session.attempts >= 3) {
      this.sessions.delete(phone);
      throw new BadRequestException('Too many incorrect attempts. Please request a new code');
    }

    const verified = 'challengeId' in session
      ? this.activeProvider instanceof DiOtpProvider && await this.activeProvider.verifyOtp(session.challengeId, code)
      : this.hashOtp(code) === session.hashedCode;
    if (!verified) {
      session.attempts += 1;
      throw new BadRequestException('Incorrect verification code. Please check and try again');
    }

    this.sessions.delete(phone);
    return true;
  }

  private async withPendingRequest<T>(phone: string, request: () => Promise<T>): Promise<T> {
    if (this.pending.has(phone)) {
      throw new BadRequestException('A verification request is already in progress. Please try again.');
    }
    this.pending.add(phone);
    try {
      return await request();
    } finally {
      this.pending.delete(phone);
    }
  }

  async send(phone: string, purpose?: string) {
    return this.sendOtp(phone, purpose);
  }

  async verify(phone: string, purpose: any, code: string) {
    return this.verifyOtp(phone, code);
  }
}
