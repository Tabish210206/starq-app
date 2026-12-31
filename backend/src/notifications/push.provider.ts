import { Injectable, Logger } from '@nestjs/common';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const deadTokenCodes = ['messaging/invalid-registration-token', 'messaging/registration-token-not-registered'];

@Injectable()
export class PushProvider {
  private readonly logger = new Logger(PushProvider.name);
  private ready = false;

  constructor() {
    try {
      if (getApps().length) {
        this.ready = true;
      } else if (process.env.FIREBASE_PROJECT_ID) {
        initializeApp({
          credential: cert({
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
          }),
        });
        this.ready = true;
        this.logger.log('Firebase Admin initialized from env');
      } else {
        this.logger.warn('FIREBASE_PROJECT_ID not set. Notifications appear in the app but no push is sent.');
      }
    } catch (error) {
      this.logger.error('Failed to initialize Firebase Admin', error);
    }
  }

  isConfigured() {
    return this.ready;
  }

  /** Sends to every token and returns the ones Firebase says are dead. */
  async send(tokens: string[], title: string, body: string, data: Record<string, string>): Promise<string[]> {
    if (!this.ready || !tokens.length) return [];
    const { responses } = await getMessaging().sendEachForMulticast({
      tokens,
      notification: { title, body },
      data,
      android: { priority: 'high', notification: { channelId: 'starq_updates' } },
    });
    return tokens.filter((_, i) => !responses[i].success && deadTokenCodes.includes(responses[i].error?.code ?? ''));
  }
}
