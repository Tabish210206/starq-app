import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';

interface DiOtpResponse {
  request_id?: string;
  expires_at?: string;
  verified?: boolean;
  error?: { code?: string };
}

@Injectable()
export class DiOtpProvider {
  readonly name = 'DIOTP';
  private readonly logger = new Logger(DiOtpProvider.name);
  private readonly apiKey = process.env.DIOTP_API_KEY?.trim();
  private readonly baseUrl = 'https://api-diotp.diorbit.com/v1';

  async startOtp(phone: string, purpose: string) {
    const { response, data } = await this.request(
      'send',
      { to: phone, country_code: 91, channel: 'sms', digits: 6, purpose },
      { 'Idempotency-Key': randomUUID() },
    );

    const expiresAt = Date.parse(data?.expires_at ?? '');
    if (response.ok && typeof data?.request_id === 'string' && data.request_id && expiresAt > Date.now()) {
      return { challengeId: data.request_id, expiresAt };
    }
    if (response.status === 429) {
      throw new HttpException('OTP send limit reached. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (data?.error?.code === 'trial_restricted') {
      throw new BadRequestException('DiOTP test mode only sends to the mobile number verified at signup.');
    }
    throw this.unavailable('send', response.status);
  }

  async verifyOtp(challengeId: string, code: string): Promise<boolean> {
    const { response, data } = await this.request('verify', { request_id: challengeId, code });

    if (response.ok && data?.verified === true && data.request_id === challengeId) return true;
    if (response.status === 400 && data?.error?.code === 'invalid_code') return false;
    if ([404, 409, 410].includes(response.status) || data?.error?.code === 'too_many_attempts') {
      throw new BadRequestException('This verification code can no longer be used. Please request a new one.');
    }
    throw this.unavailable('verify', response.status);
  }

  private async request(
    operation: 'send' | 'verify',
    body: Record<string, string | number>,
    headers: Record<string, string> = {},
  ) {
    if (!this.apiKey) throw this.unavailable(operation);

    try {
      const response = await fetch(`${this.baseUrl}/otp/${operation}`, {
        method: 'POST',
        headers: {
          ...headers,
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      const data: DiOtpResponse | null = await response.json().catch(() => null);
      return { response, data };
    } catch {
      throw this.unavailable(operation);
    }
  }

  private unavailable(operation: string, status?: number) {
    this.logger.error(`DiOTP ${operation} failed${status ? ` (HTTP ${status})` : ''}`);
    return new ServiceUnavailableException('SMS verification is temporarily unavailable. Please try again.');
  }
}
