import { BadRequestException } from '@nestjs/common';
import {
  assertCourierFields,
  assertPostalTracking,
  resolveShipmentMethod,
} from './courier-input.util';

describe('courier input', () => {
  it('defaults unknown methods to postal shipping', () => {
    expect(resolveShipmentMethod(undefined)).toBe('POST');
    expect(resolveShipmentMethod('post')).toBe('POST');
    expect(resolveShipmentMethod('COURIER')).toBe('COURIER');
  });

  it('accepts a 24-digit postal tracking code', () => {
    expect(assertPostalTracking('123456789012345678901234', true)).toBe(
      '123456789012345678901234',
    );
  });

  it('rejects courier registration without a name or iranian mobile', () => {
    expect(() =>
      assertCourierFields({ courierName: '', courierPhone: '09121234567' }),
    ).toThrow(BadRequestException);
    expect(() =>
      assertCourierFields({ courierName: 'علی', courierPhone: '123' }),
    ).toThrow('شماره تماس پیک باید موبایل معتبر ایران باشد');
  });

  it('normalizes persian digits in courier mobile numbers', () => {
    expect(
      assertCourierFields({
        courierName: 'علی رضایی',
        courierPhone: '۰۹۱۲۱۲۳۴۵۶۷',
      }),
    ).toEqual({ courierName: 'علی رضایی', courierPhone: '09121234567' });
  });
});
