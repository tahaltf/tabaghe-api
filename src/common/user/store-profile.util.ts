import { BadRequestException } from '@nestjs/common';
import { toLatinDigits } from '../../modules/listing/utils/search-digit-variants.util';

export const STORE_PROFILE_FIELDS = [
  'storePhone',
  'storeAddress',
  'storeInstagram',
  'storeTelegram',
  'storeBale',
  'storeEitaa',
  'storeWebsite',
  'storeSocialLinks',
] as const;

export type StoreProfileField = (typeof STORE_PROFILE_FIELDS)[number];

export type StoreProfileInput = Partial<
  Record<Exclude<StoreProfileField, 'storeSocialLinks'>, string | null | undefined>
> & {
  storeSocialLinks?: unknown;
};

export type StoreSocialKind = 'instagram' | 'telegram' | 'bale' | 'eitaa' | 'other';

export type StoredSocialLink = {
  kind: StoreSocialKind;
  label: string;
  url: string;
};

export type PublicStoreProfile = {
  phone: string | null;
  address: string | null;
  instagram: string | null;
  telegram: string | null;
  bale: string | null;
  eitaa: string | null;
  socials: StoredSocialLink[];
};

const HANDLE = /^[A-Za-z0-9._]{2,64}$/;

function blankToNull(value?: string | null): string | null {
  const trimmed = String(value ?? '').trim();
  return trimmed ? trimmed : null;
}

function digitsOnly(value: string): string {
  return toLatinDigits(value).replace(/\D/g, '');
}

export function normalizeStorePhone(value?: string | null): string | null {
  const raw = blankToNull(value);
  if (!raw) return null;
  let digits = digitsOnly(raw);
  if (digits.startsWith('0098')) digits = digits.slice(4);
  else if (digits.startsWith('98') && digits.length >= 12) digits = digits.slice(2);
  if (digits.startsWith('9') && digits.length === 10) digits = `0${digits}`;
  const mobile = /^09\d{9}$/.test(digits);
  const landline = /^0\d{10}$/.test(digits) && !digits.startsWith('09');
  if (!mobile && !landline) {
    throw new BadRequestException('شماره تماس فروشگاه معتبر نیست');
  }
  return digits;
}

export function normalizeStoreAddress(value?: string | null): string | null {
  const raw = blankToNull(value);
  if (!raw) return null;
  const address = raw.replace(/\s+/g, ' ').trim();
  if (address.length < 3) {
    throw new BadRequestException('آدرس فروشگاه خیلی کوتاه است');
  }
  if (address.length > 240) {
    throw new BadRequestException('آدرس فروشگاه حداکثر ۲۴۰ کاراکتر است');
  }
  return address;
}

type SocialKind = 'instagram' | 'telegram' | 'bale' | 'eitaa';

const SOCIAL_HOSTS: Record<SocialKind, string[]> = {
  instagram: ['instagram.com', 'www.instagram.com'],
  telegram: ['t.me', 'telegram.me', 'www.t.me'],
  bale: ['ble.ir', 'www.ble.ir', 'bale.ai', 'www.bale.ai'],
  eitaa: ['eitaa.com', 'www.eitaa.com'],
};

const SOCIAL_BASE: Record<SocialKind, string> = {
  instagram: 'https://instagram.com/',
  telegram: 'https://t.me/',
  bale: 'https://ble.ir/',
  eitaa: 'https://eitaa.com/',
};

const SOCIAL_LABEL: Record<SocialKind, string> = {
  instagram: 'اینستاگرام',
  telegram: 'تلگرام',
  bale: 'بله',
  eitaa: 'ایتا',
};

function extractHandle(raw: string, kind: SocialKind): string {
  const value = raw.trim();
  const looksLikeUrl = /^https?:\/\//i.test(value) || value.includes('/');
  if (!looksLikeUrl) return value.replace(/^@+/, '');

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new BadRequestException(`آدرس ${SOCIAL_LABEL[kind]} معتبر نیست`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BadRequestException(`آدرس ${SOCIAL_LABEL[kind]} معتبر نیست`);
  }
  const host = url.hostname.toLowerCase();
  if (!SOCIAL_HOSTS[kind].includes(host)) {
    throw new BadRequestException(`آدرس ${SOCIAL_LABEL[kind]} معتبر نیست`);
  }
  const handle = url.pathname.split('/').filter(Boolean)[0] ?? '';
  return handle.replace(/^@+/, '');
}

export function normalizeStoreSocial(
  kind: SocialKind,
  value?: string | null,
): string | null {
  const raw = blankToNull(value);
  if (!raw) return null;
  const handle = extractHandle(raw, kind);
  if (!HANDLE.test(handle)) {
    throw new BadRequestException(`شناسه ${SOCIAL_LABEL[kind]} معتبر نیست`);
  }
  return `${SOCIAL_BASE[kind]}${handle}`;
}

const KNOWN_SOCIAL_KINDS: SocialKind[] = ['instagram', 'telegram', 'bale', 'eitaa'];
const MAX_SOCIAL_LINKS = 8;

export function normalizeOtherSocialUrl(value?: string | null): string | null {
  const raw = blankToNull(value);
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new BadRequestException('لینک شبکه اجتماعی معتبر نیست');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BadRequestException('لینک شبکه اجتماعی معتبر نیست');
  }
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local')) {
    throw new BadRequestException('لینک شبکه اجتماعی معتبر نیست');
  }
  if (url.href.length > 200) {
    throw new BadRequestException('لینک شبکه اجتماعی حداکثر ۲۰۰ کاراکتر است');
  }
  return url.href;
}

function normalizeOtherLabel(value?: string | null): string {
  const label = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (label.length < 2) {
    throw new BadRequestException('نام شبکه اجتماعی را بنویسید');
  }
  if (label.length > 40) {
    throw new BadRequestException('نام شبکه اجتماعی حداکثر ۴۰ کاراکتر است');
  }
  return label;
}

export function normalizeStoreSocialLinks(input: unknown): StoredSocialLink[] {
  if (input == null) return [];
  if (!Array.isArray(input)) {
    throw new BadRequestException('فهرست شبکه‌های اجتماعی معتبر نیست');
  }
  if (input.length > MAX_SOCIAL_LINKS) {
    throw new BadRequestException('حداکثر ۸ شبکه اجتماعی می‌توانید اضافه کنید');
  }

  const seen = new Set<SocialKind>();
  const links: StoredSocialLink[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      throw new BadRequestException('شبکه اجتماعی معتبر نیست');
    }
    const row = item as { kind?: unknown; label?: unknown; value?: unknown; url?: unknown };
    const kind = String(row.kind ?? '').trim() as StoreSocialKind;
    const value = String(row.value ?? row.url ?? '').trim();
    if (!value && kind !== 'other') continue;
    if (KNOWN_SOCIAL_KINDS.includes(kind as SocialKind)) {
      const socialKind = kind as SocialKind;
      if (seen.has(socialKind)) {
        throw new BadRequestException(`${SOCIAL_LABEL[socialKind]} قبلاً اضافه شده است`);
      }
      const url = normalizeStoreSocial(socialKind, value);
      if (!url) continue;
      seen.add(socialKind);
      links.push({ kind: socialKind, label: SOCIAL_LABEL[socialKind], url });
      continue;
    }
    if (kind !== 'other') {
      throw new BadRequestException('شبکه اجتماعی معتبر نیست');
    }
    if (!value && !String(row.label ?? '').trim()) continue;
    links.push({
      kind: 'other',
      label: normalizeOtherLabel(String(row.label ?? '')),
      url: normalizeOtherSocialUrl(value) ?? '',
    });
    if (!links[links.length - 1].url) {
      throw new BadRequestException('لینک شبکه اجتماعی را وارد کنید');
    }
  }
  return links;
}

export function socialLinksFromUser(user: {
  storeSocialLinks?: unknown;
  storeInstagram?: string | null;
  storeTelegram?: string | null;
  storeBale?: string | null;
  storeEitaa?: string | null;
}): StoredSocialLink[] {
  if (Array.isArray(user.storeSocialLinks)) {
    return normalizeStoredSocialLinks(user.storeSocialLinks);
  }
  const fallback: Array<[SocialKind, string | null | undefined]> = [
    ['instagram', user.storeInstagram],
    ['telegram', user.storeTelegram],
    ['bale', user.storeBale],
    ['eitaa', user.storeEitaa],
  ];
  return fallback
    .filter(([, url]) => !!url?.trim())
    .map(([kind, url]) => ({
      kind,
      label: SOCIAL_LABEL[kind],
      url: url!.trim(),
    }));
}

function normalizeStoredSocialLinks(input: unknown[]): StoredSocialLink[] {
  return input.flatMap((item): StoredSocialLink[] => {
    if (!item || typeof item !== 'object') return [];
    const row = item as { kind?: unknown; label?: unknown; url?: unknown };
    const kind = String(row.kind ?? '') as StoreSocialKind;
    const url = String(row.url ?? '').trim();
    if (!url) return [];
    if (KNOWN_SOCIAL_KINDS.includes(kind as SocialKind)) {
      return [{ kind: kind as SocialKind, label: SOCIAL_LABEL[kind as SocialKind], url }];
    }
    const label = String(row.label ?? '').trim();
    if (kind !== 'other' || !label) return [];
    return [{ kind: 'other', label, url }];
  });
}

export function socialColumnsFromLinks(links: StoredSocialLink[]): {
  storeInstagram: string | null;
  storeTelegram: string | null;
  storeBale: string | null;
  storeEitaa: string | null;
  storeSocialLinks: StoredSocialLink[];
} {
  const urlOf = (kind: SocialKind) => links.find((link) => link.kind === kind)?.url ?? null;
  return {
    storeInstagram: urlOf('instagram'),
    storeTelegram: urlOf('telegram'),
    storeBale: urlOf('bale'),
    storeEitaa: urlOf('eitaa'),
    storeSocialLinks: links,
  };
}

export function normalizeStoreWebsite(value?: string | null): string | null {
  const raw = blankToNull(value);
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new BadRequestException('آدرس وب‌سایت معتبر نیست');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BadRequestException('آدرس وب‌سایت معتبر نیست');
  }
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local')) {
    throw new BadRequestException('آدرس وب‌سایت معتبر نیست');
  }
  if (url.href.length > 200) {
    throw new BadRequestException('آدرس وب‌سایت حداکثر ۲۰۰ کاراکتر است');
  }
  return url.href;
}

export function normalizeStoreProfile(
  input: StoreProfileInput,
): Record<Exclude<StoreProfileField, 'storeSocialLinks'>, string | null> {
  return {
    storePhone: normalizeStorePhone(input.storePhone),
    storeAddress: normalizeStoreAddress(input.storeAddress),
    storeInstagram: normalizeStoreSocial('instagram', input.storeInstagram),
    storeTelegram: normalizeStoreSocial('telegram', input.storeTelegram),
    storeBale: normalizeStoreSocial('bale', input.storeBale),
    storeEitaa: normalizeStoreSocial('eitaa', input.storeEitaa),
    storeWebsite: normalizeStoreWebsite(input.storeWebsite),
  };
}

export function publicStoreProfile(user: {
  storeProfileEnabled?: boolean | null;
  storePhone?: string | null;
  storeAddress?: string | null;
  storeInstagram?: string | null;
  storeTelegram?: string | null;
  storeBale?: string | null;
  storeEitaa?: string | null;
  storeWebsite?: string | null;
  storeSocialLinks?: unknown;
}): PublicStoreProfile | null {
  if (!user.storeProfileEnabled) return null;
  const socials = socialLinksFromUser(user);
  const urlOf = (kind: SocialKind) => socials.find((link) => link.kind === kind)?.url ?? null;
  const profile: PublicStoreProfile = {
    phone: user.storePhone?.trim() || null,
    address: user.storeAddress?.trim() || null,
    instagram: urlOf('instagram'),
    telegram: urlOf('telegram'),
    bale: urlOf('bale'),
    eitaa: urlOf('eitaa'),
    socials,
  };
  if (!profile.phone && !profile.address && socials.length === 0) return null;
  return profile;
}

export function touchesStoreProfile(input: StoreProfileInput): boolean {
  return STORE_PROFILE_FIELDS.some((field) => input[field] !== undefined);
}
