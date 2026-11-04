import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController } from './admin.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ComplaintsModule } from '../complaints/complaints.module';

@Module({
  imports: [PrismaModule, NotificationsModule, ComplaintsModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
