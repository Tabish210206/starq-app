import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OtpPurpose, Prisma } from '@prisma/client';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { jwtSecret, smsProvider } from '../../config/runtime-config';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizeIndianPhone } from '../phone.util';
import { IOtpProvider } from './otp.interface';
import { Fast2SmsOtpProvider } from './providers/fast2sms.provider';
import { Msg91OtpProvider } from './providers/msg91.provider';
import { DevMockOtpProvider } from './providers/dev-mock.provider';
import { DiOtpProvider } from './providers/diotp.provider';

const HOUR_MS = 60 * 60 * 1000;
const EXPIRY_SECONDS = 300;
const RESEND_SECONDS = 30;
const MAX_PHONE_SENDS = 5;
const MAX_IP_SENDS = 20;
const MAX_ATTEMPTS = 3;

@Injectable()
export class OtpService {
  private readonly activeProvider?: IOtpProvider | DiOtpProvider;
  private readonly secret = jwtSecret(process.env.JWT_SECRET);
  private pruneAfter = 0;

  constructor(
    fast2Sms: Fast2SmsOtpProvider,
    msg91: Msg91OtpProvider,
    devMock: DevMockOtpProvider,
    private readonly prisma: PrismaService,
    diOtp: DiOtpProvider,
  ) {
    if (process.env.PLAY_REVIEW_MODE === 'true') return;
    const provider = smsProvider(process.env);
    this.activeProvider = provider === 'DIOTP' ? diOtp : provider === 'FAST2SMS' ? fast2Sms : provider === 'MSG91' ? msg91
      : process.env.NODE_ENV !== 'production' ? devMock : undefined;
    if (this.activeProvider) new Logger(OtpService.name).log(`Active OTP provider: ${this.activeProvider.name}`);
  }

  private phone(raw: string): string {
    const phone = normalizeIndianPhone(raw);
    if (!phone) throw new BadRequestException('Enter a valid 10-digit Indian mobile number');
    return phone;
  }

  private digest(value: string): Buffer {
    return createHmac('sha256', this.secret).update(value).digest();
  }

  async send(rawPhone: string, purpose: OtpPurpose, ip: string) {
    const provider = this.activeProvider;
    if (!provider) throw new ServiceUnavailableException('SMS verification is unavailable');
    const phone = this.phone(rawPhone);
    const phoneLockKey = this.digest(`phone:${phone}`).readInt32BE();
    const ipDigest = this.digest(`ip:${ip}`);
    const ipHash = ipDigest.toString('hex');
    const now = Date.now();
    if (now >= this.pruneAfter) {
      this.pruneAfter = now + HOUR_MS;
      await this.prisma.otpCode.deleteMany({ where: { createdAt: { lt: new Date(now - 24 * HOUR_MS) } } });
    }

    const { id, code, createdAt } = await this.prisma.$transaction(async (tx) => {
      // Reserve quota before calling the SMS service; parallel requests must not race the counts.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(1, ${phoneLockKey}::int)`;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(2, ${ipDigest.readInt32BE()}::int)`;
      const createdAt = new Date();
      const hourAgo = new Date(createdAt.getTime() - HOUR_MS);
      const phoneSends = await tx.otpCode.findMany({
        where: { phone, createdAt: { gt: hourAgo } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, purpose: true, codeHash: true },
        take: MAX_PHONE_SENDS,
      });
      if (phoneSends.length >= MAX_PHONE_SENDS ||
          phoneSends[0]?.createdAt.getTime() > createdAt.getTime() - RESEND_SECONDS * 1000 ||
          await tx.otpCode.count({ where: { ipHash, createdAt: { gt: hourAgo } } }) >= MAX_IP_SENDS) {
        throw new HttpException('Too many OTP requests. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
      }
      let code: string | undefined;
      let codeHash = '';
      if (!(provider instanceof DiOtpProvider)) {
        do {
          code = randomInt(100000, 1000000).toString();
          codeHash = this.digest(`otp:${phone}:${purpose}:${code}`).toString('hex');
        } while (phoneSends.some((challenge) => challenge.purpose === purpose && challenge.codeHash === codeHash));
      }
      const { id } = await tx.otpCode.create({
        data: { phone, purpose, ipHash, codeHash, expiresAt: createdAt, createdAt },
        select: { id: true },
      });
      return { id, code, createdAt };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

    let challenge: { challengeId: string; expiresAt: number } | undefined;
    if (provider instanceof DiOtpProvider) {
      challenge = await provider.startOtp(phone, purpose === 'REGISTER' ? 'signup' : 'login');
    } else {
      const result = await provider.sendOtp(phone, code);
      if (!result.success) throw new ServiceUnavailableException('Failed to dispatch SMS verification code');
    }
    const expiresAt = new Date(challenge?.expiresAt ?? Date.now() + EXPIRY_SECONDS * 1000);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(1, ${phoneLockKey}::int)`;
      const activatedAt = new Date();
      const { count } = await tx.otpCode.updateMany({
        where: { id, consumedAt: null },
        data: { expiresAt, providerRequestId: challenge?.challengeId },
      });
      if (count !== 1) throw new ServiceUnavailableException('Verification code was superseded');
      await tx.otpCode.updateMany({
        where: { phone, purpose, consumedAt: null, createdAt: { lt: createdAt } },
        data: { consumedAt: activatedAt },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    return {
      success: true,
      message: 'Verification code sent successfully',
      resendIn: RESEND_SECONDS,
      expiresIn: Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000)),
      ...(provider.name === 'DEV_MOCK' ? { devOtp: code } : {}),
    };
  }

  async verify(rawPhone: string, purpose: OtpPurpose, code: string): Promise<void> {
    if (!this.activeProvider) throw new ServiceUnavailableException('SMS verification is unavailable');
    const phone = this.phone(rawPhone);
    const candidate = code.trim();
    if (!/^\d{6}$/.test(candidate)) throw new BadRequestException('Enter the 6-digit OTP');

    const now = new Date();
    const open = { phone, purpose, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: MAX_ATTEMPTS } };
    const session = await this.prisma.otpCode.findFirst({
      where: open,
      select: { id: true, codeHash: true, providerRequestId: true },
    });
    if (!session) throw new BadRequestException('Request a new verification code');

    if (this.activeProvider instanceof DiOtpProvider) {
      if (!session.providerRequestId) throw new BadRequestException('Request a new verification code');
      const reserved = await this.prisma.otpCode.updateMany({
        where: { id: session.id, ...open, expiresAt: { gt: new Date() } },
        data: { attempts: { increment: 1 } },
      });
      if (!reserved.count) throw new BadRequestException('Incorrect or expired verification code');
      const matches = await this.activeProvider.verifyOtp(session.providerRequestId, candidate);
      if (!matches) throw new BadRequestException('Incorrect or expired verification code');
      const consumed = await this.prisma.otpCode.updateMany({
        where: { id: session.id, consumedAt: null, expiresAt: { gt: new Date() } },
        data: { consumedAt: new Date() },
      });
      if (!consumed.count) throw new BadRequestException('Incorrect or expired verification code');
      return;
    }

    const expected = Buffer.from(session.codeHash, 'hex');
    const supplied = this.digest(`otp:${phone}:${purpose}:${candidate}`);
    const matches = expected.length === supplied.length && timingSafeEqual(expected, supplied);
    const { count } = await this.prisma.otpCode.updateMany({
      where: { id: session.id, ...open, expiresAt: { gt: new Date() } },
      data: matches ? { consumedAt: new Date() } : { attempts: { increment: 1 } },
    });
    if (!matches || count !== 1) throw new BadRequestException('Incorrect or expired verification code');
  }
}
