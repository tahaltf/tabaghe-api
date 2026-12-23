import { BadRequestException } from '@nestjs/common';
import {
  normalizeStorePhone,
  normalizeStoreProfile,
  normalizeStoreSocial,
  normalizeStoreSocialLinks,
  normalizeStoreWebsite,
  publicStoreProfile,
} from './store-profile.util';

describe('store-profile.util', () => {
  it('normalizes iranian mobile and landline', () => {
    expect(normalizeStorePhone('۰۹۱۲۳۴۵۶۷۸۹')).toBe('09123456789');
    expect(normalizeStorePhone('+98 912 345 6789')).toBe('09123456789');
    expect(normalizeStorePhone('021-88776655')).toBe('02188776655');
    expect(normalizeStorePhone('')).toBeNull();
  });

  it('rejects invalid store phone', () => {
    expect(() => normalizeStorePhone('123')).toThrow(BadRequestException);
  });

  it('builds canonical social urls from handle or link', () => {
    expect(normalizeStoreSocial('instagram', '@sahar.shop')).toBe(
      'https://instagram.com/sahar.shop',
    );
    expect(
      normalizeStoreSocial('telegram', 'https://t.me/sahar_channel'),
    ).toBe('https://t.me/sahar_channel');
    expect(normalizeStoreSocial('bale', 'ble.ir/saharshop')).toBe(
      'https://ble.ir/saharshop',
    );
  });

  it('rejects foreign social hosts and unsafe websites', () => {
    expect(() =>
      normalizeStoreSocial('instagram', 'https://evil.example/sahar'),
    ).toThrow(BadRequestException);
    expect(() => normalizeStoreWebsite('javascript:alert(1)')).toThrow(
      BadRequestException,
    );
  });

  it('hides store profile unless admin enabled it and a field is filled', () => {
    expect(
      publicStoreProfile({
        storeProfileEnabled: false,
        storePhone: '09123456789',
      }),
    ).toBeNull();
    expect(
      publicStoreProfile({
        storeProfileEnabled: true,
        storePhone: '09123456789',
        storeInstagram: 'https://instagram.com/sahar',
      }),
    ).toEqual({
      phone: '09123456789',
      address: null,
      instagram: 'https://instagram.com/sahar',
      telegram: null,
      bale: null,
      eitaa: null,
      socials: [
        {
          kind: 'instagram',
          label: 'اینستاگرام',
          url: 'https://instagram.com/sahar',
        },
      ],
    });
  });

  it('keeps only added social networks and accepts a custom link', () => {
    expect(
      normalizeStoreSocialLinks([
        { kind: 'telegram', value: '@sahar_channel' },
        { kind: 'other', label: 'روبیکا', value: 'rubika.ir/saharshop' },
      ]),
    ).toEqual([
      { kind: 'telegram', label: 'تلگرام', url: 'https://t.me/sahar_channel' },
      { kind: 'other', label: 'روبیکا', url: 'https://rubika.ir/saharshop' },
    ]);
  });

  it('normalizes a full store payload', () => {
    expect(
      normalizeStoreProfile({
        storePhone: '09120000000',
        storeAddress: '  تهران،   ولیعصر ',
        storeWebsite: 'sahar.example',
      }),
    ).toMatchObject({
      storePhone: '09120000000',
      storeAddress: 'تهران، ولیعصر',
      storeWebsite: 'https://sahar.example/',
    });
  });
});
