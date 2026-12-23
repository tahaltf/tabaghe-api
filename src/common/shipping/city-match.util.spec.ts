import {
  isIranMobile,
  isSameCity,
  normalizePlaceName,
  parseCityFromAddressSnapshot,
} from './city-match.util';
import { hasShipmentProof } from './shipment-proof.util';

describe('city match', () => {
  it('treats arabic yeh/kaf and extra spaces as the same city', () => {
    expect(normalizePlaceName('  تهران  ')).toBe('تهران');
    expect(normalizePlaceName('\u062A\u0647\u0631\u0627\u0646')).toBe(
      normalizePlaceName('\u062A\u0647\u0631\u0627\u0646'.replace('\u06CC', '\u064A')),
    );
    expect(normalizePlaceName('\u06A9\u0631\u062C')).toBe(
      normalizePlaceName('\u0643\u0631\u062C'),
    );
    expect(
      isSameCity(
        { province: 'تهران', city: 'تهران' },
        { province: 'تهران', city: 'تهران' },
      ),
    ).toBe(true);
    expect(
      isSameCity(
        { province: 'اصفهان', city: 'اصفهان' },
        { province: 'تهران', city: 'تهران' },
      ),
    ).toBe(false);
  });

  it('does not allow courier when a city is missing', () => {
    expect(isSameCity({ province: 'تهران', city: '' }, { province: 'تهران', city: 'تهران' })).toBe(
      false,
    );
  });

  it('parses checkout address snapshots', () => {
    expect(parseCityFromAddressSnapshot('تهران، تهران، خیابان آزادی')).toEqual({
      province: 'تهران',
      city: 'تهران',
    });
  });

  it('accepts iranian mobiles and courier proof without a postal code', () => {
    expect(isIranMobile('09121234567')).toBe(true);
    expect(isIranMobile('9121234567')).toBe(false);
    expect(
      hasShipmentProof({
        trackingCode: null,
        shipmentMethod: 'COURIER',
        courierName: 'علی',
      }),
    ).toBe(true);
    expect(
      hasShipmentProof({
        trackingCode: null,
        shipmentMethod: 'POST',
      }),
    ).toBe(false);
  });
});
