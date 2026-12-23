export type CityPlace = {
  province?: string | null;
  city?: string | null;
};

const ARABIC_YEH = /\u064A/g;
const ARABIC_KAF = /\u0643/g;
const WHITESPACE = /\s+/g;

export function normalizePlaceName(value?: string | null): string {
  return String(value ?? '')
    .replace(ARABIC_YEH, 'ی')
    .replace(ARABIC_KAF, 'ک')
    .replace(WHITESPACE, ' ')
    .trim();
}

export function hasKnownCity(place?: CityPlace | null): boolean {
  return Boolean(
    normalizePlaceName(place?.province) && normalizePlaceName(place?.city),
  );
}

export function isSameCity(
  origin?: CityPlace | null,
  destination?: CityPlace | null,
): boolean {
  if (!hasKnownCity(origin) || !hasKnownCity(destination)) return false;
  return (
    normalizePlaceName(origin?.province) ===
      normalizePlaceName(destination?.province) &&
    normalizePlaceName(origin?.city) === normalizePlaceName(destination?.city)
  );
}

/** Reads «استان، شهر، ...» snapshots written at checkout. */
export function parseCityFromAddressSnapshot(
  address?: string | null,
): CityPlace | null {
  const raw = String(address ?? '').trim();
  if (!raw) return null;
  const parts = raw
    .split('،')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  return { province: parts[0], city: parts[1] };
}

export function normalizeIranMobile(value?: string | null): string {
  const digits = String(value ?? '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/\D/g, '');
  if (digits.startsWith('98') && digits.length === 12) {
    return `0${digits.slice(2)}`;
  }
  return digits;
}

export function isIranMobile(value?: string | null): boolean {
  return /^09\d{9}$/.test(normalizeIranMobile(value));
}
