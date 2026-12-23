import { Module } from '@nestjs/common';
import { RepairService } from './repair.service';
import { RepairController } from './repair.controller';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { NotificationModule } from '../notification/notification.module';
import { PaymentsModule } from '../payments/payments.module';
import { UsersModule } from '../users/users.module';
import { ShipmentCityService } from '../orders/shipment-city.service';

@Module({
  imports: [PrismaModule, NotificationModule, PaymentsModule, UsersModule],
  controllers: [RepairController],
  providers: [RepairService, ShipmentCityService],
})
export class RepairModule {}
