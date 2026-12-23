import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { RawResponse } from '../../../common/decorators/raw-response.decorator';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Express } from 'express';
import { nationalCardMulterOptions } from '../../../common/upload/national-card-upload.config';
import { validateUploadedFileSignature } from '../../../common/upload/validate-uploaded-file.util';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { RequirePermission } from '../../auth/decorators/require-permission.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AdminUsersQueryService } from '../services/admin-users-query.service';
import { AdminUserCategoryFeesService } from '../services/admin-user-category-fees.service';
import { AdminUserListQueryDto } from '../dto/admin-query.dto';
import { UpsertUserCategoryFeesDto } from '../dto/admin-user-category-fees.dto';
import { TokenService } from '../../auth/services/token.service';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { AdminSetUserPasswordDto } from '../dto/admin-user-password.dto';
import { AdminSetUserActivationDto } from '../dto/admin-user-activation.dto';
import { AdminSetUserRatingDto } from '../dto/admin-user-rating.dto';
import { AdminSetUserTrustScoreDto } from '../dto/admin-user-trust-score.dto';
import { AdminSetUserApprovedDto } from '../dto/admin-user-approved.dto';
import { AdminSetUserPayoutOnShipmentDto } from '../dto/admin-user-payout-on-shipment.dto';
import { AdminSetUserStoreProfileDto } from '../dto/admin-user-store-profile.dto';
import { AdminUpdateUserReferralSettingsDto } from '../dto/admin-user-referral-settings.dto';
import { AdminCreateUserDto } from '../dto/admin-create-user.dto';
import { AdminUpdateUserProfileDto } from '../dto/admin-update-user-profile.dto';
import { PatchUserPanelAccessDto } from '../../users/dto/patch-user-panel-access.dto';
import { UserPanelAccessService } from '../../users/user-panel-access.service';
import { AuthenticatedUser } from '../../../shared/contracts/auth';
import {
  ACCESS_COOKIE,
  extractBearerToken,
  readCookie,
  REFRESH_COOKIE,
  setAuthCookies,
  setImpersonationStashCookies,
} from '../../auth/auth-cookies.util';

@Controller('admin/users')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN)
@RequirePermission('users.view')
export class AdminUsersQueryController {
  constructor(
    private readonly service: AdminUsersQueryService,
    private readonly categoryFees: AdminUserCategoryFeesService,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    private readonly panelAccess: UserPanelAccessService,
  ) {}

  @Get()
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: AdminUserListQueryDto,
  ) {
    return this.service.list(actor, query);
  }

  @Get('export-phones.txt')
  @RawResponse()
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @Header(
    'Content-Disposition',
    'attachment; filename="user-phones.txt"',
  )
  exportPhonesTxt(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: AdminUserListQueryDto,
  ) {
    return this.service.exportPhonesTxt(actor, query);
  }

  @Get('export.csv')
  @RawResponse()
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="users.csv"')
  exportUsersCsv(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: AdminUserListQueryDto,
  ) {
    return this.service.exportUsersCsv(actor, query);
  }

  @Get(':id')
  detail(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string) {
    return this.service.detail(actor, id);
  }

  @Get(':id/activities')
  activities(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    return this.service.activities(actor, id, limit);
  }

  @Get(':id/login-logs')
  loginLogs(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    return this.service.loginLogs(actor, id, limit);
  }

  @Get(':id/rating-history')
  ratingHistory(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ) {
    return this.service.ratingHistory(actor, id, limit);
  }

  @Get(':id/chats')
  listUserChats(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.service.listUserChats(actor, id);
  }

  @Get(':id/panel-access')
  getPanelAccess(@Param('id') id: string) {
    return this.panelAccess.getResolvedForUser(id);
  }

  @Patch(':id/panel-access')
  @RequirePermission('users.update')
  patchPanelAccess(
    @Param('id') id: string,
    @Body() dto: PatchUserPanelAccessDto,
  ) {
    return this.panelAccess.updateForUser(id, dto.panelAccess);
  }

  @Patch(':id/toggle-role')
  @RequirePermission('users.update')
  toggleRole(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string) {
    return this.service.toggleRole(actor, id);
  }

  @Patch(':id/profile')
  @RequirePermission('users.update')
  @UseInterceptors(
    FileInterceptor('nationalCardImage', nationalCardMulterOptions),
  )
  updateProfile(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminUpdateUserProfileDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    validateUploadedFileSignature(file, ['jpeg', 'png', 'webp'], 'تصویر کارت ملی');
    return this.service.updateUserProfile(actor, id, dto, file?.filename);
  }

  @Patch(':id/password')
  @RequirePermission('users.update')
  setPassword(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserPasswordDto,
  ) {
    return this.service.setUserPassword(actor, id, dto.password);
  }

  @Patch(':id/activation')
  @RequirePermission('users.update')
  setActivation(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserActivationDto,
  ) {
    return this.service.setUserActivation(actor, id, dto.isActive);
  }

  @Patch(':id/approved')
  @RequirePermission('users.update')
  setApproved(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserApprovedDto,
  ) {
    return this.service.setUserApproved(actor, id, dto.isApproved);
  }

  @Patch(':id/payout-on-shipment')
  @RequirePermission('users.update')
  setPayoutOnShipment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserPayoutOnShipmentDto,
  ) {
    return this.service.setUserPayoutOnShipment(actor, id, dto.payoutOnShipment);
  }

  @Patch(':id/store-profile')
  @RequirePermission('users.update')
  setStoreProfile(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserStoreProfileDto,
  ) {
    return this.service.setUserStoreProfile(actor, id, dto.storeProfileEnabled);
  }

  @Patch(':id/rating')
  @RequirePermission('users.update')
  setRating(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserRatingDto,
  ) {
    return this.service.setUserRating(actor, id, dto.rating);
  }

  @Patch(':id/trust-score')
  @RequirePermission('users.update')
  setTrustScore(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminSetUserTrustScoreDto,
  ) {
    return this.service.setUserTrustScore(actor, id, dto.trustScore);
  }

  @Patch(':id/referral-settings')
  @RequirePermission('users.update')
  updateReferralSettings(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AdminUpdateUserReferralSettingsDto,
  ) {
    return this.service.updateUserReferralSettings(actor, id, dto);
  }

  @Post()
  @RequirePermission('users.create')
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: AdminCreateUserDto,
  ) {
    return this.service.createUser(actor, dto);
  }

  @Get(':id/plan')
  getUserPlan(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.service.getUserPlanInfo(actor, id);
  }

  @Get(':id/category-fees')
  getCategoryFees(@Param('id') id: string) {
    return this.categoryFees.list(id);
  }

  @Put(':id/category-fees')
  @RequirePermission('users.update')
  upsertCategoryFees(
    @Param('id') id: string,
    @Body() dto: UpsertUserCategoryFeesDto,
  ) {
    return this.categoryFees.upsert(id, dto);
  }

  @Patch(':id/plan')
  @RequirePermission('users.update')
  setUserPlan(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { planId?: string },
  ) {
    if (
      !body?.planId ||
      typeof body.planId !== 'string' ||
      !body.planId.trim()
    ) {
      throw new BadRequestException('شناسه پلن الزامی است');
    }
    return this.service.assignPlanToUser(actor, id, body.planId.trim());
  }

  @Delete(':id/plan')
  @RequirePermission('users.update')
  cancelUserPlan(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.service.cancelActiveUserPlan(actor, id);
  }

  /**
   * Admin impersonation: returns a token pair for the target user.
   * Stashes current admin cookies HttpOnly so stop-impersonation can restore them.
   */
  @Post(':id/impersonate')
  async impersonate(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        phone: true,
        role: true,
        status: true,
        isVerified: true,
      },
    });
    if (!user) throw new NotFoundException('کاربر پیدا نشد');
    const pair = this.tokens.signPair({
      sub: user.id,
      phone: user.phone,
      role: user.role,
      status: user.status,
      isVerified: user.isVerified,
    });

    const adminAccess =
      extractBearerToken(req) || readCookie(req, ACCESS_COOKIE);
    const adminRefresh = readCookie(req, REFRESH_COOKIE);
    const ttl = {
      accessSec: this.tokens.accessTtlSeconds(),
      refreshSec: this.tokens.refreshTtlSeconds(),
    };
    if (adminAccess && adminRefresh) {
      setImpersonationStashCookies(
        res,
        { accessToken: adminAccess, refreshToken: adminRefresh },
        ttl,
      );
    }
    setAuthCookies(res, pair, ttl);

    return { ...pair, user };
  }
}
