import { BadRequestException } from '@nestjs/common';
import {
  isIranMobile,
  normalizeIranMobile,
} from './city-match.util';

export type ShipmentMethodInput = 'POST' | 'COURIER';

export type CourierShipmentInput = {
  shipmentMethod?: string | null;
  trackingCode?: string | null;
  courierName?: string | null;
  courierPhone?: string | null;
  courierPhoto?: string | null;
  originAddressId?: string | null;
};

export function resolveShipmentMethod(
  raw?: string | null,
): ShipmentMethodInput {
  return String(raw ?? '').trim().toUpperCase() === 'COURIER'
    ? 'COURIER'
    : 'POST';
}

export function assertCourierFields(input: CourierShipmentInput): {
  courierName: string;
  courierPhone: string;
} {
  const courierName = String(input.courierName ?? '').trim();
  const courierPhone = normalizeIranMobile(input.courierPhone);
  if (courierName.length < 2) {
    throw new BadRequestException('نام پیک الزامی است');
  }
  if (!isIranMobile(courierPhone)) {
    throw new BadRequestException('شماره تماس پیک باید موبایل معتبر ایران باشد');
  }
  return { courierName, courierPhone };
}

export function assertPostalTracking(
  trackingCode: string | null | undefined,
  exact24: boolean,
): string {
  const code = String(trackingCode ?? '').trim();
  if (exact24) {
    if (!/^\d{24}$/.test(code)) {
      throw new BadRequestException('کد رهگیری باید دقیقاً ۲۴ رقم باشد.');
    }
    return code;
  }
  if (code.length < 3) {
    throw new BadRequestException('کد رهگیری برای ارسال پستی الزامی است');
  }
  return code;
}
