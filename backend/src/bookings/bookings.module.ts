import { Module } from '@nestjs/common';
import { BookingsService } from './bookings.service';
import { BookingsController } from './bookings.controller';
import { PricingModule } from '../pricing/pricing.module';
import { PricingService } from '../pricing/pricing.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { RewardsModule } from '../rewards/rewards.module';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [PricingModule, NotificationsModule, RewardsModule, PaymentsModule],
  controllers: [BookingsController],
  providers: [BookingsService, PricingService],
  exports: [BookingsService],
})
export class BookingsModule {}
