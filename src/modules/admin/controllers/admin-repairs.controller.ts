import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { RequirePermission } from '../../auth/decorators/require-permission.decorator';
import { AdminRepairsService } from '../services/admin-repairs.service';
import { AdminRepairListQueryDto } from '../dto/admin-query.dto';
import {
  AdminApproveRepairDto,
  AdminRejectRepairDto,
  AdminSetResultDto,
  AdminShipBackDto,
} from '../dto/admin-repair.dto';
import { repairShipmentMulterOptions } from '../../../common/upload/repair-media-upload.config';
import { validateUploadedFileSignature } from '../../../common/upload/validate-uploaded-file.util';
import { Throttle } from '@nestjs/throttler';

@Controller('admin/repair-requests')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN)
@RequirePermission('repairs.view')
export class AdminRepairsController {
  constructor(private readonly service: AdminRepairsService) {}

  @Get()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  list(@Query() query: AdminRepairListQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  detail(@Param('id') id: string) {
    return this.service.detail(id);
  }

  @Patch(':id/approve')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  approve(@Param('id') id: string, @Body() dto: AdminApproveRepairDto) {
    return this.service.approve(id, dto);
  }

  @Patch(':id/reject')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  reject(@Param('id') id: string, @Body() dto: AdminRejectRepairDto) {
    return this.service.reject(id, dto);
  }

  @Patch(':id/mark-received')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  markReceived(@Param('id') id: string) {
    return this.service.markReceived(id);
  }

  @Patch(':id/start-inspection')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  startInspection(@Param('id') id: string) {
    return this.service.startInspection(id);
  }

  @Patch(':id/set-result')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  setResult(@Param('id') id: string, @Body() dto: AdminSetResultDto) {
    return this.service.setResult(id, dto);
  }

  @Patch(':id/ready-to-ship')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  readyToShip(@Param('id') id: string) {
    return this.service.markReadyToShip(id);
  }

  @Patch(':id/ship-back')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'video', maxCount: 1 },
        { name: 'photo', maxCount: 1 },
      ],
      repairShipmentMulterOptions,
    ),
  )
  shipBack(
    @Param('id') id: string,
    @Body() dto: AdminShipBackDto,
    @UploadedFiles()
    files?: { video?: Express.Multer.File[]; photo?: Express.Multer.File[] },
  ) {
    const photo = files?.photo?.[0];
    if (photo) {
      if (photo.size > 5 * 1024 * 1024) {
        throw new BadRequestException('حجم عکس پیک نباید بیشتر از ۵ مگابایت باشد');
      }
      validateUploadedFileSignature(photo, ['jpeg', 'png', 'webp'], 'عکس پیک');
    }
    return this.service.shipBack(id, dto, files?.video?.[0], photo);
  }

  @Patch(':id/cancel')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  cancel(@Param('id') id: string, @Body('reason') reason?: string) {
    return this.service.cancel(id, reason);
  }

  @Patch(':id/complete')
  @RequirePermission('repairs.update')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  complete(@Param('id') id: string) {
    return this.service.complete(id);
  }
}
