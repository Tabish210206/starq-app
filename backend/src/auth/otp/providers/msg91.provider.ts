import { Injectable, Logger } from '@nestjs/common';
import { IOtpProvider, OtpSendResult } from '../otp.interface';

@Injectable()
export class Msg91OtpProvider implements IOtpProvider {
  readonly name = 'MSG91';
  private readonly logger = new Logger(Msg91OtpProvider.name);
  private readonly authKey = process.env.MSG91_AUTH_KEY?.trim();
  private readonly templateId = process.env.MSG91_TEMPLATE_ID?.trim();

  async sendOtp(phone: string, otp: string): Promise<OtpSendResult> {
    if (!this.authKey || !this.templateId) {
      this.logger.error('MSG91_AUTH_KEY or MSG91_TEMPLATE_ID is not configured');
      return { success: false, error: 'MSG91 service configuration missing' };
    }

    try {
      const cleanedPhone = phone.replace(/\D/g, '').slice(-10);
      const url = new URL('https://control.msg91.com/api/v5/otp');
      url.search = new URLSearchParams({ template_id: this.templateId, mobile: `91${cleanedPhone}`, otp }).toString();

      const response = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
        headers: {
          authkey: this.authKey,
          'Content-Type': 'application/json',
        },
      });

      const data: any = await response.json();
      if (response.ok && data?.type === 'success') {
        return { success: true, messageId: data.message };
      }

      this.logger.error(`MSG91 rejected OTP delivery (HTTP ${response.status})`);
      return { success: false };
    } catch {
      this.logger.error('MSG91 network failure');
      return { success: false };
    }
  }
}
