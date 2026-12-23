import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsOptional,
  IsString,
  MaxLength,
  IsEmail,
} from 'class-validator';

export class UpdateSettingsDto {
  @IsOptional() @IsString() firstName?: string;
  @IsOptional() @IsString() lastName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80, { message: 'نام نمایشی حداکثر ۸۰ کاراکتر است' })
  displayName?: string;

  @IsOptional()
  @IsEmail({}, { message: 'فرمت ایمیل صحیح نیست' })
  email?: string;

  @IsOptional() @IsString() @MaxLength(200) bio?: string;
  @IsOptional() @IsString() avatar?: string;
  @IsOptional() @IsString() nationalCardImage?: string;

  @IsOptional() @IsBoolean() notifyEmail?: boolean;
  @IsOptional() @IsBoolean() notifySms?: boolean;
  @IsOptional() @IsBoolean() notifyPush?: boolean;

  /** تاریخ تولد — اختیاری؛ برای تخفیف‌های مناسبتی */
  @IsOptional()
  @IsDateString()
  birthDate?: string | null;

  @IsOptional() @IsString() @MaxLength(20) storePhone?: string;
  @IsOptional() @IsString() @MaxLength(240) storeAddress?: string;
  @IsOptional() @IsString() @MaxLength(200) storeInstagram?: string;
  @IsOptional() @IsString() @MaxLength(200) storeTelegram?: string;
  @IsOptional() @IsString() @MaxLength(200) storeBale?: string;
  @IsOptional() @IsString() @MaxLength(200) storeEitaa?: string;
  @IsOptional() @IsString() @MaxLength(200) storeWebsite?: string;
  @IsOptional() @IsArray() storeSocialLinks?: Array<{
    kind?: string;
    label?: string;
    value?: string;
    url?: string;
  }>;
}
