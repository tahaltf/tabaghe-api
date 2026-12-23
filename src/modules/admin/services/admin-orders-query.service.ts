import { Injectable, NotFoundException } from '@nestjs/common';
import {
  OrderType,
  Prisma,
  WalletTransactionStatus,
  WalletTransactionType,
  CheckoutSessionSource,
} from '@prisma/client';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  buildPaginationMeta,
  PaginatedResult,
} from '../../../shared/contracts/pagination';
import { AdminOrderListQueryDto } from '../dto/admin-query.dto';
import {
  ADMIN_ORDER_SURVEY_SELECT,
  mapSurveyForAdmin,
} from './admin-order-survey.util';
import { ShipmentCityService } from '../../orders/shipment-city.service';

const ORDER_LIST_INCLUDE = {
  listing: { select: { id: true, title: true, type: true, thumbnail: true } },
  buyer: {
    select: { id: true, firstName: true, lastName: true, displayName: true, phone: true },
  },
  seller: {
    select: { id: true, firstName: true, lastName: true, displayName: true, phone: true },
  },
  checkoutSession: { select: { id: true, source: true } },
  postPurchaseSurveys: {
    select: ADMIN_ORDER_SURVEY_SELECT,
    orderBy: { role: 'asc' as const },
  },
} satisfies Prisma.OrderInclude;

export type AdminOrderItem = Prisma.OrderGetPayload<{
  include: typeof ORDER_LIST_INCLUDE;
}>;

@Injectable()
export class AdminOrdersQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shipmentCity: ShipmentCityService,
  ) {}

  async list(
    query: AdminOrderListQueryDto,
  ): Promise<PaginatedResult<AdminOrderItem>> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const skip = (page - 1) * pageSize;

    const where: Prisma.OrderWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;
    if (query.purchaseSource === 'CART') {
      where.checkoutSession = { is: { source: CheckoutSessionSource.CART } };
    } else if (query.purchaseSource === 'DIRECT') {
      where.OR = [
        { checkoutSessionId: null },
        { checkoutSession: { is: { source: CheckoutSessionSource.DIRECT } } },
      ];
    }
    if (query.search) {
      const s = query.search.trim();
      const searchOr: Prisma.OrderWhereInput[] = [
        { id: { contains: s } },
        { trackingCode: { contains: s } },
        { listing: { title: { contains: s, mode: 'insensitive' } } },
        { buyer: { phone: { contains: s } } },
        { seller: { phone: { contains: s } } },
      ];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: searchOr }];
        delete where.OR;
      } else {
        where.OR = searchOr;
      }
    }

    const dir: 'asc' | 'desc' = query.sortDir === 'asc' ? 'asc' : 'desc';
    const orderBy: Prisma.OrderOrderByWithRelationInput =
      query.sortBy === 'updatedAt' ? { updatedAt: dir } : { createdAt: dir };

    const [itemsRaw, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: ORDER_LIST_INCLUDE,
        orderBy,
        skip,
        take: pageSize,
      }),
      this.prisma.order.count({ where }),
    ]);

    const exchangeOfferIds = [
      ...new Set(
        itemsRaw
          .filter((o) => o.type === OrderType.EXCHANGE && !!o.exchangeOfferId)
          .map((o) => o.exchangeOfferId as string),
      ),
    ];
    const offers = exchangeOfferIds.length
      ? await this.prisma.exchangeOffer.findMany({
          where: { id: { in: exchangeOfferIds } },
          select: { id: true, title: true, images: true },
        })
      : [];
    const offerMetaById = new Map(
      offers.map((o) => [
        o.id,
        { title: o.title, thumbnail: o.images?.[0] ?? null },
      ]),
    );

    const items = itemsRaw.map((o) => {
      const offerMeta =
        o.type === OrderType.EXCHANGE && o.exchangeOfferId
          ? offerMetaById.get(o.exchangeOfferId)
          : undefined;
      const { postPurchaseSurveys, ...rest } = o;
      return {
        ...rest,
        exchangeOfferTitle: offerMeta?.title ?? null,
        exchangeOfferThumbnail: offerMeta?.thumbnail ?? null,
        postPurchaseSurveys: (postPurchaseSurveys ?? []).map(mapSurveyForAdmin),
      };
    });

    return {
      items: items as unknown as AdminOrderItem[],
      pagination: buildPaginationMeta(page, pageSize, total),
    };
  }

  async detail(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        listing: {
          select: {
            id: true,
            title: true,
            description: true,
            type: true,
            thumbnail: true,
            gallery: true,
            category: { select: { id: true, title: true } },
            direct: { select: { price: true } },
            auction: { select: { basePrice: true, highestBidAmount: true } },
            exchange: { select: { desiredDescription: true } },
          },
        },
        buyer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
            nationalCode: true,
            avatar: true,
          },
        },
        seller: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
            shabaNumber: true,
            avatar: true,
          },
        },
        reviews: true,
        checkoutSession: { select: { id: true, source: true } },
        postPurchaseSurveys: {
          select: ADMIN_ORDER_SURVEY_SELECT,
          orderBy: { role: 'asc' },
        },
      },
    });
    if (!order) throw new NotFoundException('سفارش یافت نشد');

    const { postPurchaseSurveys, ...orderRest } = order;

    let exchangeOfferDetails: {
      extraPayment: number;
      isPayerMe: boolean;
    } | null = null;
    let exchangeOffer: {
      title?: string | null;
      description?: string | null;
      images?: string[];
      thumbnail?: string | null;
    } | null = null;
    if (order.type === OrderType.EXCHANGE && order.exchangeOfferId) {
      const offer = await this.prisma.exchangeOffer.findUnique({
        where: { id: order.exchangeOfferId },
        select: {
          extraPayment: true,
          isPayerMe: true,
          title: true,
          description: true,
          images: true,
        },
      });
      if (offer) {
        exchangeOfferDetails = {
          extraPayment: Number(offer.extraPayment),
          isPayerMe: offer.isPayerMe,
        };
        exchangeOffer = {
          title: offer.title,
          description: offer.description,
          images: offer.images ?? [],
          thumbnail: offer.images?.[0] ?? null,
        };
      }
    }

    let exchangePaymentSources: {
      buyer: 'GATEWAY' | 'WALLET' | 'UNKNOWN';
      seller: 'GATEWAY' | 'WALLET' | 'UNKNOWN';
    } | null = null;
    if (order.type === OrderType.EXCHANGE) {
      const inferred: {
        buyer: 'GATEWAY' | 'WALLET' | 'UNKNOWN';
        seller: 'GATEWAY' | 'WALLET' | 'UNKNOWN';
      } = {
        buyer: 'WALLET',
        seller: 'WALLET',
      };
      const settlements = await this.prisma.walletTransaction.findMany({
        where: {
          wallet: {
            userId: { in: [order.buyerId, order.sellerId] },
          },
          AND: [
            { type: WalletTransactionType.SETTLEMENT },
            { status: WalletTransactionStatus.SUCCESS },
            { meta: { path: ['kind'], equals: 'order-escrow' } },
            {
              OR: [
                { meta: { path: ['orderId'], equals: order.id } },
                { meta: { path: ['listingId'], equals: order.listingId } },
              ],
            },
          ],
        },
        select: {
          wallet: { select: { userId: true } },
          meta: true,
        },
      });
      for (const tx of settlements) {
        const meta = (tx.meta as Record<string, unknown> | null) ?? {};
        const src = String(meta['paymentSource'] ?? '').toUpperCase();
        const mapped: 'GATEWAY' | 'WALLET' | null =
          src === 'GATEWAY' ? 'GATEWAY' : src === 'WALLET' ? 'WALLET' : null;
        if (!mapped) continue;
        if (tx.wallet.userId === order.buyerId) inferred.buyer = mapped;
        if (tx.wallet.userId === order.sellerId) inferred.seller = mapped;
      }
      exchangePaymentSources = inferred;
    }

    let purchaseEscrowPresence: {
      sellerBlocked: boolean;
      buyerPaid: boolean;
    } | null = null;
    if (order.type === OrderType.DIRECT) {
      const [sellerWallet, buyerWallet] = await Promise.all([
        this.prisma.wallet.findUnique({
          where: { userId: order.sellerId },
          select: { id: true },
        }),
        this.prisma.wallet.findUnique({
          where: { userId: order.buyerId },
          select: { id: true },
        }),
      ]);
      let sellerBlocked = false;
      let buyerPaid = false;
      if (sellerWallet) {
        const rows = await this.prisma.walletTransaction.findMany({
          where: {
            walletId: sellerWallet.id,
            type: WalletTransactionType.DEPOSIT,
            status: WalletTransactionStatus.PENDING,
            OR: [
              { referenceId: order.id },
              { referenceId: order.listingId },
            ],
          },
          select: { meta: true },
        });
        sellerBlocked = rows.some((row) => {
          const meta = (row.meta ?? {}) as Record<string, unknown>;
          if (String(meta['kind'] ?? '') !== 'order-escrow') return false;
          if (String(meta['phase'] ?? '') !== 'seller_blocked') return false;
          const metaOrderId = String(meta['orderId'] ?? '').trim();
          if (metaOrderId) return metaOrderId === order.id;
          return (
            String(meta['listingId'] ?? order.listingId) === order.listingId
          );
        });
      }
      if (buyerWallet) {
        const rows = await this.prisma.walletTransaction.findMany({
          where: {
            walletId: buyerWallet.id,
            type: WalletTransactionType.SETTLEMENT,
            status: WalletTransactionStatus.SUCCESS,
            OR: [
              { referenceId: order.id },
              { referenceId: order.listingId },
            ],
          },
          select: { meta: true },
        });
        buyerPaid = rows.some((row) => {
          const meta = (row.meta ?? {}) as Record<string, unknown>;
          if (String(meta['kind'] ?? '') !== 'order-escrow') return false;
          const phase = String(meta['phase'] ?? '');
          if (phase !== 'buyer_paid' && phase !== 'exchange_participant_paid') {
            return false;
          }
          const metaOrderId = String(meta['orderId'] ?? '').trim();
          if (metaOrderId) return metaOrderId === order.id;
          return (
            String(meta['listingId'] ?? order.listingId) === order.listingId
          );
        });
      }
      purchaseEscrowPresence = { sellerBlocked, buyerPaid };
    }

    const courierEligibility = await this.shipmentCity.eligibilityForOrder(order);

    return {
      ...orderRest,
      postPurchaseSurveys: (postPurchaseSurveys ?? []).map(mapSurveyForAdmin),
      exchangeOfferDetails,
      exchangeOffer,
      exchangePaymentSources,
      purchaseEscrowPresence,
      courierEligibility,
    };
  }
}
