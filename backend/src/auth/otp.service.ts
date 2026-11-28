import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { OtpPurpose } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const OTP_LENGTH = 6;
const OTP_TTL_SECONDS = 5 * 60;
const RESEND_COOLDOWN_SECONDS = 30;
const MAX_SENDS_PER_HOUR = 5;
const MAX_VERIFY_ATTEMPTS = 5;

/**
 * Phone OTP issuing + verification.
 *
 * SMS delivery is pluggable through OTP_PROVIDER:
 *   - "twofactor" : 2Factor.in (needs TWOFACTOR_API_KEY, optional TWOFACTOR_TEMPLATE)
 *   - "msg91"     : MSG91 OTP API (needs MSG91_AUTH_KEY + MSG91_TEMPLATE_ID, DLT approved)
 *   - "console"   : no SMS, OTP is printed in the server log (development only)
 *
 * In non-production with the console provider the OTP is also returned to the
 * app as `devOtp` so the flow can be tested on a phone without SMS credits.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(private prisma: PrismaService) {}

  private get isProd() {
    return process.env.NODE_ENV === 'production';
  }

  private get provider(): string {
    return (process.env.OTP_PROVIDER || 'console').trim().toLowerCase();
  }

  private hash(phone: string, purpose: OtpPurpose, code: string) {
    const secret = process.env.OTP_SECRET || process.env.JWT_SECRET || 'starq_otp_secret';
    return crypto.createHmac('sha256', secret).update(`${phone}:${purpose}:${code}`).digest('hex');
  }

  private generateCode(): string {
    const max = 10 ** OTP_LENGTH;
    return crypto.randomInt(0, max).toString().padStart(OTP_LENGTH, '0');
  }

  async sendOtp(phone: string) {
    return this.send(phone, OtpPurpose.LOGIN);
  }

  async verifyOtp(phone: string, code: string) {
    return this.verify(phone, OtpPurpose.LOGIN, code);
  }

  async send(phone: string, purpose: OtpPurpose = OtpPurpose.LOGIN) {
    if (this.isProd && this.provider === 'console') {
      throw new ServiceUnavailableException(
        'SMS provider is not configured. Set OTP_PROVIDER and its API key on the server.',
      );
    }

    const now = Date.now();
    const last = await this.prisma.otpCode.findFirst({
      where: { phone, purpose },
      orderBy: { createdAt: 'desc' },
    });
    if (last && now - last.createdAt.getTime() < RESEND_COOLDOWN_SECONDS * 1000) {
      const wait = Math.ceil((RESEND_COOLDOWN_SECONDS * 1000 - (now - last.createdAt.getTime())) / 1000);
      throw new HttpException(`Please wait ${wait}s before requesting another OTP`, HttpStatus.TOO_MANY_REQUESTS);
    }

    const sentLastHour = await this.prisma.otpCode.count({
      where: { phone, createdAt: { gte: new Date(now - 60 * 60 * 1000) } },
    });
    if (sentLastHour >= MAX_SENDS_PER_HOUR) {
      throw new HttpException('Too many OTP requests. Try again after some time.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = this.generateCode();

    // Invalidate older unused codes for the same phone + purpose
    await this.prisma.otpCode.updateMany({
      where: { phone, purpose, consumedAt: null },
      data: { consumedAt: new Date() },
    });

    await this.prisma.otpCode.create({
      data: {
        phone,
        purpose,
        codeHash: this.hash(phone, purpose, code),
        expiresAt: new Date(now + OTP_TTL_SECONDS * 1000),
      },
    });

    await this.deliver(phone, code);

    const response: Record<string, any> = {
      success: true,
      expiresIn: OTP_TTL_SECONDS,
      resendIn: RESEND_COOLDOWN_SECONDS,
      provider: this.provider,
    };
    if (!this.isProd && this.provider === 'console') {
      response.devOtp = code;
    }
    return response;
  }

  /** Verifies and consumes the latest OTP. Throws on failure. */
  async verify(phone: string, purpose: OtpPurpose, code: string): Promise<true> {
    const clean = String(code || '').replace(/\D/g, '');
    if (clean.length !== OTP_LENGTH) throw new BadRequestException('Enter the 6-digit OTP');

    const record = await this.prisma.otpCode.findFirst({
      where: { phone, purpose, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!record) throw new BadRequestException('OTP not found. Please request a new one.');
    if (record.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('OTP has expired. Please request a new one.');
    }
    if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
      throw new BadRequestException('Too many wrong attempts. Please request a new OTP.');
    }

    const expected = Buffer.from(record.codeHash, 'hex');
    const actual = Buffer.from(this.hash(phone, purpose, clean), 'hex');
    const ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);

    if (!ok) {
      await this.prisma.otpCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      const left = MAX_VERIFY_ATTEMPTS - record.attempts - 1;
      throw new BadRequestException(left > 0 ? `Incorrect OTP. ${left} attempt(s) left.` : 'Incorrect OTP. Please request a new one.');
    }

    await this.prisma.otpCode.update({ where: { id: record.id }, data: { consumedAt: new Date() } });
    return true;
  }

  private async deliver(phone: string, code: string) {
    const provider = this.provider;
    try {
      if (provider === 'twofactor') {
        const key = process.env.TWOFACTOR_API_KEY;
        if (!key) throw new Error('TWOFACTOR_API_KEY missing');
        const template = process.env.TWOFACTOR_TEMPLATE ? `/${encodeURIComponent(process.env.TWOFACTOR_TEMPLATE)}` : '';
        const url = `https://2factor.in/API/V1/${encodeURIComponent(key)}/SMS/+91${phone}/${code}${template}`;
        const res = await fetch(url);
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok || body?.Status !== 'Success') {
          throw new Error(`2Factor error: ${body?.Details || res.status}`);
        }
        return;
      }

      if (provider === 'msg91') {
        const authKey = process.env.MSG91_AUTH_KEY;
        const templateId = process.env.MSG91_TEMPLATE_ID;
        if (!authKey || !templateId) throw new Error('MSG91_AUTH_KEY / MSG91_TEMPLATE_ID missing');
        const url = `https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(templateId)}&mobile=91${phone}&otp=${code}&otp_length=${OTP_LENGTH}&otp_expiry=${OTP_TTL_SECONDS / 60}`;
        const res = await fetch(url, { method: 'POST', headers: { authkey: authKey, 'Content-Type': 'application/json' } });
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok || body?.type === 'error') {
          throw new Error(`MSG91 error: ${body?.message || res.status}`);
        }
        return;
      }

      // console provider (development)
      this.logger.warn(`[DEV OTP] ${phone} -> ${code}`);
    } catch (err: any) {
      this.logger.error(`OTP delivery failed for ${phone.slice(0, 2)}******${phone.slice(-2)}: ${err?.message || err}`);
      throw new ServiceUnavailableException('Could not send OTP SMS right now. Please try again.');
    }
  }
}
