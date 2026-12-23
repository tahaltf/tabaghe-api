import { ShipmentCityService } from './shipment-city.service';

describe('ShipmentCityService', () => {
  const prisma = {
    postalCodeCache: { findUnique: jest.fn() },
    systemSetting: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    address: { findMany: jest.fn() },
  };
  const service = new ShipmentCityService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.systemSetting.findMany.mockResolvedValue([
      { key: 'PLATFORM_PROVINCE', value: 'تهران' },
      { key: 'PLATFORM_CITY', value: 'تهران' },
    ]);
    prisma.address.findMany.mockResolvedValue([
      {
        id: 'addr-1',
        title: 'خانه',
        province: 'تهران',
        city: 'تهران',
      },
    ]);
  });

  it('enables seller courier only when a saved origin matches the buyer city', async () => {
    const sameCity = await service.eligibilityForOrder({
      id: 'ord-1',
      type: 'DIRECT',
      sellerId: 'seller-1',
      buyerId: 'buyer-1',
      shippingProvince: 'تهران',
      shippingCity: 'تهران',
    });
    expect(sameCity.sellerToDestination).toBe(true);
    expect(sameCity.sellerOriginAddresses).toHaveLength(1);

    const otherCity = await service.eligibilityForOrder({
      id: 'ord-2',
      type: 'DIRECT',
      sellerId: 'seller-1',
      buyerId: 'buyer-1',
      shippingProvince: 'اصفهان',
      shippingCity: 'اصفهان',
    });
    expect(otherCity.sellerToDestination).toBe(false);
    expect(otherCity.sellerOriginAddresses).toHaveLength(0);
  });

  it('keeps courier hidden when city is unknown and postal cache has no match', async () => {
    prisma.address.findMany.mockResolvedValue([]);
    prisma.postalCodeCache.findUnique.mockResolvedValue(null);
    const eligibility = await service.eligibilityForOrder({
      id: 'ord-legacy',
      type: 'DIRECT',
      sellerId: 'seller-1',
      buyerId: 'buyer-1',
      shippingAddress: 'آدرس ناقص بدون شهر',
      shippingPostalCode: '1234567890',
    });
    expect(eligibility.sellerToDestination).toBe(false);
  });

  it('resolves legacy city from postal cache when stored city is missing', async () => {
    prisma.postalCodeCache.findUnique.mockResolvedValue({
      success: true,
      province: 'تهران',
      city: 'تهران',
    });
    const eligibility = await service.eligibilityForOrder({
      id: 'ord-postal',
      type: 'DIRECT',
      sellerId: 'seller-1',
      buyerId: 'buyer-1',
      shippingPostalCode: '1234567890',
    });
    expect(eligibility.sellerToDestination).toBe(true);
  });

  it('enables hub courier only when buyer city matches hub city', async () => {
    const eligibility = await service.eligibilityForOrder({
      id: 'ord-hub',
      type: 'EXCHANGE',
      sellerId: 'seller-1',
      buyerId: 'buyer-1',
      shippingProvince: 'تهران',
      shippingCity: 'تهران',
      sellerShippingProvince: 'اصفهان',
      sellerShippingCity: 'اصفهان',
      platformProvince: 'تهران',
      platformCity: 'تهران',
    });
    expect(eligibility.buyerToHub).toBe(true);
    expect(eligibility.sellerToHub).toBe(false);
    expect(eligibility.hubToBuyer).toBe(true);
    expect(eligibility.hubToSeller).toBe(false);
  });
});
