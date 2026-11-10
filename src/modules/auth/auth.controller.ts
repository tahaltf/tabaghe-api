import {
  Body,
  Controller,
  Post,
  HttpCode,
  HttpStatus,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { RequestOtpDto, VerifyOtpDto } from './dto/otp.dto';
import { RefreshDto } from './dto/refresh.dto';
import { PasswordLoginDto } from './dto/password-login.dto';
import { AdminVerifyOtpDto } from './dto/admin-verify-otp.dto';
import { extractClientRequestMeta } from '../../common/http/client-ip.util';
import { TokenService } from './services/token.service';
import {
  clearAuthCookies,
  clearImpersonationCookies,
  IMP_ACCESS_COOKIE,
  IMP_REFRESH_COOKIE,
  readCookie,
  REFRESH_COOKIE,
  setAuthCookies,
} from './auth-cookies.util';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly tokens: TokenService,
  ) {}

  /**
   * مرحله اول: درخواست کد تایید
   * سیستم بررسی می‌کند اگر فاصله زمانی رعایت شده باشد، پیامک ارسال می‌کند.
   */
  @Post('request')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async request(@Body() dto: RequestOtpDto) {
    return this.authService.requestOtp(dto.phone);
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async verify(
    @Body() dto: VerifyOtpDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.authService.verifyOtp(
      dto.phone,
      dto.code,
      extractClientRequestMeta(req),
      dto.referralCode,
    );
    this.writeSessionCookies(res, session.accessToken, session.refreshToken);
    return session;
  }

  /** مرحله ۱ ورود ادمین — پس از تایید رمز، OTP به موبایل ادمین ارسال می‌شود */
  @Post('login-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async loginWithPassword(@Body() dto: PasswordLoginDto) {
    return this.authService.requestAdminPasswordLogin(
      dto.username,
      dto.password,
    );
  }

  /** مرحله ۲ ورود ادمین — تایید کد پیامکی */
  @Post('admin/verify-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async verifyAdminLoginOtp(
    @Body() dto: AdminVerifyOtpDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.authService.verifyAdminLoginOtp(
      dto.challengeToken,
      dto.code,
      extractClientRequestMeta(req),
    );
    this.writeSessionCookies(res, session.accessToken, session.refreshToken);
    return session;
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async refresh(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const refreshToken =
      (dto.refreshToken || '').trim() || readCookie(req, REFRESH_COOKIE);
    if (!refreshToken) {
      throw new UnauthorizedException('توکن تمدید موجود نیست.');
    }
    const session = await this.authService.refresh(refreshToken);
    this.writeSessionCookies(res, session.accessToken, session.refreshToken);
    return session;
  }

  /** Clear auth cookies (and impersonation stash). */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Res({ passthrough: true }) res: Response) {
    clearAuthCookies(res);
    clearImpersonationCookies(res);
    return { ok: true };
  }

  /**
   * Restore admin session after impersonation.
   * Reads stashed admin tokens from HttpOnly cookies.
   */
  @Post('stop-impersonation')
  @HttpCode(HttpStatus.OK)
  async stopImpersonation(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const adminAccess = readCookie(req, IMP_ACCESS_COOKIE);
    const adminRefresh = readCookie(req, IMP_REFRESH_COOKIE);
    if (!adminAccess || !adminRefresh) {
      throw new UnauthorizedException('نشست ادمین برای بازگشت موجود نیست.');
    }
    // Validate refresh so we don't restore garbage.
    this.tokens.verifyRefresh(adminRefresh);
    this.writeSessionCookies(res, adminAccess, adminRefresh);
    clearImpersonationCookies(res);
    return {
      accessToken: adminAccess,
      refreshToken: adminRefresh,
      restored: true,
    };
  }

  private writeSessionCookies(
    res: Response,
    accessToken: string,
    refreshToken: string,
  ): void {
    setAuthCookies(
      res,
      { accessToken, refreshToken },
      {
        accessSec: this.tokens.accessTtlSeconds(),
        refreshSec: this.tokens.refreshTtlSeconds(),
      },
    );
  }
}
