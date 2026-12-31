import { Injectable } from '@nestjs/common';
import { createTransport } from 'nodemailer';

/** Email over the owner's SMTP account. Does nothing until SMTP_HOST and MAIL_FROM are set. */
@Injectable()
export class MailProvider {
  isConfigured() {
    return !!(process.env.SMTP_HOST?.trim() && process.env.MAIL_FROM?.trim());
  }

  async send(to: string, subject: string, text: string): Promise<boolean> {
    if (!this.isConfigured() || !isRealEmail(to)) return false;
    const port = Number(process.env.SMTP_PORT) || 587;
    const user = process.env.SMTP_USER?.trim();
    const transport = createTransport({
      host: process.env.SMTP_HOST!.trim(),
      port,
      secure: port === 465,
      requireTLS: port !== 465 && !!user,
      ...(user ? { auth: { user, pass: process.env.SMTP_PASS ?? '' } } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    try {
      await transport.sendMail({ from: process.env.MAIL_FROM!.trim(), to, subject, text });
      return true;
    } finally {
      transport.close();
    }
  }
}

/** Phone-only accounts and deleted accounts hold placeholder addresses that no one can read. */
export function isRealEmail(email?: string | null): email is string {
  return !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/@phone\.starq\.app$|\.invalid$/i.test(email);
}
