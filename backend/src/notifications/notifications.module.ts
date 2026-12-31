import { Module as NestModule } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { BookingSmsProvider } from './booking-sms.provider';
import { MailProvider } from './mail.provider';
import { PushProvider } from './push.provider';

@NestModule({
  imports: [PrismaModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, PushProvider, BookingSmsProvider, MailProvider],
  exports: [NotificationsService],
})
export class NotificationsModule {}
