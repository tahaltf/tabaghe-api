import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  CityPlace,
  hasKnownCity,
  isSameCity,
  parseCityFromAddressSnapshot,
} from '../../common/shipping/city-match.util';

export type CourierOriginAddress = {
  id: string;
  title: string;
  province: string;
  city: string;
};

export type OrderCourierEligibility = {
  sellerToDestination: boolean;
  buyerToHub: boolean;
  sellerToHub: boolean;
  hubToBuyer: boolean;
  hubToSeller: boolean;
  returnBuyerToSeller: boolean;
  sellerOriginAddresses: CourierOriginAddress[];
};

type OrderCitySource = {
  id: string;
  type: string;
  sellerId: string;
  buyerId: string;
  shippingAddress?: string | null;
  shippingPostalCode?: string | null;
  shippingProvince?: string | null;
  shippingCity?: string | null;
  sellerShippingAddress?: string | null;
  sellerShippingPostalCode?: string | null;
  sellerShippingProvince?: string | null;
  sellerShippingCity?: string | null;
  platformProvince?: string | null;
  platformCity?: string | null;
  cancelReason?: string | null;
  requiresVerification?: boolean | null;
};

@Injectable()
export class ShipmentCityService {
  constructor(private readonly prisma: PrismaService) {}

  async resolvePlace(input: {
    province?: string | null;
    city?: string | null;
    postalCode?: string | null;
    address?: string | null;
  }): Promise<CityPlace | null> {
    if (hasKnownCity(input)) {
      return { province: input.province, city: input.city };
    }
    const postal = String(input.postalCode ?? '').replace(/\D/g, '');
    if (postal.length === 10) {
      const cached = await this.prisma.postalCodeCache.findUnique({
        where: { postalCode: postal },
        select: { province: true, city: true, success: true },
      });
      if (cached?.success && hasKnownCity(cached)) {
        return { province: cached.province, city: cached.city };
      }
    }
    const parsed = parseCityFromAddressSnapshot(input.address);
    return hasKnownCity(parsed) ? parsed : null;
  }

  async resolveHubPlace(order?: {
    platformProvince?: string | null;
    platformCity?: string | null;
  } | null): Promise<CityPlace | null> {
    const orderHub = {
      province: order?.platformProvince,
      city: order?.platformCity,
    };
    if (hasKnownCity(orderHub)) {
      return orderHub;
    }
    const rows = await this.prisma.systemSetting.findMany({
      where: { key: { in: ['PLATFORM_PROVINCE', 'PLATFORM_CITY'] } },
      select: { key: true, value: true },
    });
    const map = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const place = {
      province: map.PLATFORM_PROVINCE,
      city: map.PLATFORM_CITY,
    };
    return hasKnownCity(place) ? place : null;
  }

  async sellerOriginAddresses(
    sellerId: string,
    destination: CityPlace | null,
  ): Promise<CourierOriginAddress[]> {
    if (!destination) return [];
    const addresses = await this.prisma.address.findMany({
      where: { userId: sellerId },
      select: { id: true, title: true, province: true, city: true },
      orderBy: { createdAt: 'desc' },
    });
    return addresses.filter((address) => isSameCity(address, destination));
  }

  async eligibilityForOrder(
    order: OrderCitySource,
  ): Promise<OrderCourierEligibility> {
    const buyerPlace = await this.resolvePlace({
      province: order.shippingProvince,
      city: order.shippingCity,
      postalCode: order.shippingPostalCode,
      address: order.shippingAddress,
    });
    let sellerPlace = await this.resolvePlace({
      province: order.sellerShippingProvince,
      city: order.sellerShippingCity,
      postalCode: order.sellerShippingPostalCode,
      address: order.sellerShippingAddress,
    });
    if (!sellerPlace) {
      const sellerAddresses = await this.prisma.address.findMany({
        where: { userId: order.sellerId },
        select: { province: true, city: true },
      });
      if (sellerAddresses.length === 1 && hasKnownCity(sellerAddresses[0])) {
        sellerPlace = sellerAddresses[0];
      }
    }
    const hubPlace = await this.resolveHubPlace(order);
    const needsHub =
      order.type === 'EXCHANGE' || Boolean(order.requiresVerification);
    const sellerDestination = needsHub ? hubPlace : buyerPlace;
    const sellerOrigins = await this.sellerOriginAddresses(
      order.sellerId,
      sellerDestination,
    );

    let returnDestination = sellerPlace;
    if (!returnDestination) {
      returnDestination = await this.resolveReturnDestination(order);
    }

    return {
      sellerToDestination: sellerOrigins.length > 0,
      buyerToHub: isSameCity(buyerPlace, hubPlace),
      sellerToHub: isSameCity(sellerPlace, hubPlace),
      hubToBuyer: isSameCity(hubPlace, buyerPlace),
      hubToSeller: isSameCity(hubPlace, sellerPlace),
      returnBuyerToSeller: isSameCity(buyerPlace, returnDestination),
      sellerOriginAddresses: sellerOrigins,
    };
  }

  async assertSellerCourierOrigin(params: {
    sellerId: string;
    originAddressId?: string | null;
    destination: CityPlace | null;
  }): Promise<CourierOriginAddress> {
    const matches = await this.sellerOriginAddresses(
      params.sellerId,
      params.destination,
    );
    const selected =
      matches.find((item) => item.id === params.originAddressId) ??
      (matches.length === 1 ? matches[0] : null);
    if (!selected) {
      throw new BadRequestException(
        'برای ارسال با پیک باید آدرس مبدأ هم‌شهر مقصد را انتخاب کنید',
      );
    }
    return selected;
  }

  async repairHubPlace(repair: {
    availableSlots?: unknown;
  }): Promise<CityPlace | null> {
    const slots = Array.isArray(repair.availableSlots)
      ? (repair.availableSlots as Array<{
          pickupPostalCode?: string;
          pickupAddress?: string;
        }>)
      : [];
    const slot = slots.find((item) => item.pickupPostalCode || item.pickupAddress);
    if (slot?.pickupPostalCode) {
      const fromPostal = await this.resolvePlace({
        postalCode: slot.pickupPostalCode,
        address: slot.pickupAddress,
      });
      if (fromPostal) return fromPostal;
    }
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: 'PLATFORM_ADDRESSES' },
      select: { value: true },
    });
    try {
      const parsed = JSON.parse(setting?.value || '[]');
      if (Array.isArray(parsed)) {
        const match =
          parsed.find(
            (item) =>
              slot?.pickupAddress &&
              String(item?.address ?? '').trim() ===
                String(slot.pickupAddress).trim(),
          ) ?? parsed[0];
        if (match && hasKnownCity(match)) {
          return { province: match.province, city: match.city };
        }
        if (match?.postalCode) {
          return this.resolvePlace({
            postalCode: match.postalCode,
            address: match.address,
          });
        }
      }
    } catch {
      /* ignore */
    }
    return this.resolveHubPlace(null);
  }

  async repairCourierEligibility(userId: string, repair: {
    availableSlots?: unknown;
    shippingProvince?: string | null;
    shippingCity?: string | null;
  }) {
    const hub = await this.repairHubPlace(repair);
    const origins = await this.sellerOriginAddresses(userId, hub);
    const storedOriginPlace = {
      province: repair.shippingProvince,
      city: repair.shippingCity,
    };
    const storedOrigin = hasKnownCity(storedOriginPlace)
      ? storedOriginPlace
      : null;
    return {
      userToHub: origins.length > 0,
      hubToUser: storedOrigin
        ? isSameCity(hub, storedOrigin)
        : origins.length > 0,
      originAddresses: origins,
    };
  }

  private async resolveReturnDestination(
    order: OrderCitySource,
  ): Promise<CityPlace | null> {
    const raw = String(order.cancelReason ?? '');
    const postalMatch = raw.match(/کدپستی مقصد[:\s]*([0-9۰-۹]{10})/);
    if (postalMatch?.[1]) {
      const place = await this.resolvePlace({ postalCode: postalMatch[1] });
      if (place) return place;
    }
    const sellerAddresses = await this.prisma.address.findMany({
      where: { userId: order.sellerId },
      select: { province: true, city: true },
    });
    if (sellerAddresses.length === 1 && hasKnownCity(sellerAddresses[0])) {
      return sellerAddresses[0];
    }
    return null;
  }
}
