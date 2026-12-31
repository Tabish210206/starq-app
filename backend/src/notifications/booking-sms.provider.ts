import { Injectable, Logger } from '@nestjs/common';

/**
 * Booking SMS through DiOTP, the provider that already sends OTPs.
 *
 * DiOTP publishes only its OTP calls; it hands out the transactional endpoint per account. Until that
 * URL, the DLT-approved template ID and the sender ID are all set, this channel does nothing.
 * The template must carry two variables: booking number, then a status of at most 30 characters.
 */
@Injectable()
export class BookingSmsProvider {
  private readonly logger = new Logger(BookingSmsProvider.name);

  isConfigured() {
    return !!this.config();
  }

  async send(phone: string, bookingNumber: string, status: string): Promise<boolean> {
    const config = this.config();
    const to = phone.replace(/\D/g, '').slice(-10);
    if (!config || to.length !== 10) return false;
    const response = await fetch(config.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to, country_code: 91, channel: 'sms', sender_id: config.senderId,
        template: config.templateId, variables: [bookingNumber, status.slice(0, 30)],
      }),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (!response.ok) this.logger.warn(`Booking SMS rejected (HTTP ${response.status})`);
    return response.ok;
  }

  private config() {
    const apiKey = process.env.DIOTP_API_KEY?.trim();
    const url = process.env.BOOKING_SMS_URL?.trim();
    const templateId = process.env.BOOKING_SMS_TEMPLATE_ID?.trim();
    const senderId = process.env.BOOKING_SMS_SENDER_ID?.trim();
    if (!apiKey || !url?.startsWith('https://') || !templateId || !senderId) return undefined;
    return { apiKey, url, templateId, senderId };
  }
}
