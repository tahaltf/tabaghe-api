import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExchangeOfferStatus,
  ListingStatus,
  ListingType,
  NotificationType,
  OrderStatus,
  Prisma,
  UserRole,
  WalletTransactionStatus,
  WalletTransactionType,
} from '@prisma/client';
import { PrismaService } from '../../../../infrastructure/prisma/prisma.service';

import {
  SetExchangeHubReceiptDto,
  SetHubShippingCodesDto,
  SetParticipantShippingDto,
} from '../../dto/admin-order.dto';
import { OrderReputationService } from '../../../orders/order-reputation.service';
import { WalletService } from '../../../wallet/wallet.service';
import { OrdersService } from '../../../orders/orders.service';
import { ListingCommandService } from '../../../listing/services/listing-command.service';
import { buildOrderTicketSubject } from '../../../../common/ticket-message.util';
import {
  isExchangeAutoConfirmDue,
  isExchangeLegConfirmDeadlineExpired,
  isFirstHubShipmentForLeg,
  mergeExchangeLegConfirmDeadline,
  resolveExchangeLegConfirmDeadline,
} from '../../../../common/order/exchange-hub-confirm-deadline.util';
import { OperationalNotifyService } from '../../../notification/operational-notify.service';
import { OrdersEarlyEscrowService } from '../../../orders/services/command/orders-early-escrow.service';
import { ShipmentCityService } from '../../../orders/shipment-city.service';
import {
  assertCourierFields,
  resolveShipmentMethod,
} from '../../../../common/shipping/courier-input.util';
import {
  courierSummary,
  hasShipmentProof,
  shipmentProofCode,
} from '../../../../common/shipping/shipment-proof.util';

@Injectable()
export class AdminOrdersHubService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orderReputation: OrderReputationService,
    private readonly walletService: WalletService,
    private readonly ordersService: OrdersService,
    private readonly listingCommand: ListingCommandService,
    private readonly operationalNotify: OperationalNotifyService,
    private readonly earlyEscrow: OrdersEarlyEscrowService,
    private readonly shipmentCity: ShipmentCityService,
  ) {}

  private async dispatchHubNotifications(
    rows: Prisma.NotificationCreateManyInput[],
  ): Promise<void> {
    if (!rows.length) return;
    await this.operationalNotify.notifyMany(
      rows.map((row) => ({
        userId: row.userId,
        type: row.type,
        title: row.title,
        message: row.message,
        meta: row.meta as Record<string, unknown>,
      })),
    );
  }

  async setHubShippingCodes(id: string, dto: SetHubShippingCodesDto) {
    const existing = await this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        type: true,
        buyerId: true,
        sellerId: true,
        listingId: true,
        exchangeOfferId: true,
        verificationFee: true,
        status: true,
        hubToBuyerTrackingCode: true,
        hubToSellerTrackingCode: true,
        hubToBuyerShipmentMethod: true,
        hubToSellerShipmentMethod: true,
        hubToBuyerCourierName: true,
        hubToSellerCourierName: true,
        shippingProvince: true,
        shippingCity: true,
        shippingPostalCode: true,
        shippingAddress: true,
        sellerShippingProvince: true,
        sellerShippingCity: true,
        sellerShippingPostalCode: true,
        sellerShippingAddress: true,
        platformProvince: true,
        platformCity: true,
        exchangeHubInspection: true,
        buyerConfirmDeadline: true,
        cancelReason: true,
        totalAmount: true,
        sellerRevenue: true,
        sellerEscrowReleasedAt: true,
        tradeReputationAt: true,
      },
    });
    if (!existing) throw new NotFoundException('سفارش یافت نشد');
    const inspection =
      (existing.exchangeHubInspection as Record<string, unknown> | null) ??
      null;
    const isDirectHubReturnFlow =
      (existing.type === 'DIRECT' || existing.type === 'AUCTION') &&
      existing.status === OrderStatus.REJECTED_AT_HUB;
    const isExchangeReturnFlow =
      existing.type === 'EXCHANGE' &&
      (existing.status === OrderStatus.REJECTED_AT_HUB ||
        existing.status === OrderStatus.CANCELLED) &&
      inspection?.['resolution'] === 'RETURN_BOTH_TO_SENDERS';
    const canShipNormalFlow =
      existing.status === OrderStatus.VERIFIED_AT_HUB ||
      existing.status === OrderStatus.SHIPPED_TO_BUYER;
    if (!canShipNormalFlow && !isExchangeReturnFlow && !isDirectHubReturnFlow) {
      throw new BadRequestException(
        'این سفارش در وضعیت مناسب برای ارسال از هاب نیست',
      );
    }

    const buyerMethod = dto.hubToBuyerShipmentMethod
      ? resolveShipmentMethod(dto.hubToBuyerShipmentMethod)
      : dto.hubToBuyerTrackingCode
        ? 'POST'
        : existing.hubToBuyerShipmentMethod;
    const sellerMethod = dto.hubToSellerShipmentMethod
      ? resolveShipmentMethod(dto.hubToSellerShipmentMethod)
      : dto.hubToSellerTrackingCode
        ? 'POST'
        : existing.hubToSellerShipmentMethod;

    if (dto.hubToBuyerShipmentMethod === 'COURIER' || dto.hubToBuyerCourierName) {
      const courier = assertCourierFields({
        courierName: dto.hubToBuyerCourierName,
        courierPhone: dto.hubToBuyerCourierPhone,
      });
      dto.hubToBuyerCourierName = courier.courierName;
      dto.hubToBuyerCourierPhone = courier.courierPhone;
      const eligibility = await this.shipmentCity.eligibilityForOrder({
        ...existing,
        type: existing.type,
        requiresVerification: true,
      });
      if (!eligibility.hubToBuyer) {
        throw new BadRequestException(
          'ارسال با پیک فقط وقتی استان و شهر هاب و گیرنده یکی باشد ممکن است',
        );
      }
    }
    if (
      (existing.type === 'EXCHANGE' || isDirectHubReturnFlow) &&
      (dto.hubToSellerShipmentMethod === 'COURIER' || dto.hubToSellerCourierName)
    ) {
      const courier = assertCourierFields({
        courierName: dto.hubToSellerCourierName,
        courierPhone: dto.hubToSellerCourierPhone,
      });
      dto.hubToSellerCourierName = courier.courierName;
      dto.hubToSellerCourierPhone = courier.courierPhone;
      const eligibility = await this.shipmentCity.eligibilityForOrder({
        ...existing,
        type: existing.type,
        requiresVerification: true,
      });
      if (!eligibility.hubToSeller) {
        throw new BadRequestException(
          'ارسال با پیک فقط وقتی استان و شهر هاب و گیرنده یکی باشد ممکن است',
        );
      }
    }

    if (isDirectHubReturnFlow) {
      const sellerReturnProof = shipmentProofCode({
        trackingCode: dto.hubToSellerTrackingCode,
        shipmentMethod: sellerMethod,
        courierName: dto.hubToSellerCourierName,
      });
      if (!sellerReturnProof) {
        throw new BadRequestException(
          'کد رهگیری یا اطلاعات پیک مرجوع از هاب به فروشنده الزامی است',
        );
      }
    }

    const nextBuyerTracking = shipmentProofCode({
      trackingCode:
        dto.hubToBuyerShipmentMethod === 'COURIER'
          ? null
          : (dto.hubToBuyerTrackingCode ?? existing.hubToBuyerTrackingCode),
      shipmentMethod:
        dto.hubToBuyerShipmentMethod ?? existing.hubToBuyerShipmentMethod,
      courierName:
        dto.hubToBuyerCourierName ?? existing.hubToBuyerCourierName,
    });
    const nextSellerTracking =
      existing.type === 'EXCHANGE' || isDirectHubReturnFlow
        ? shipmentProofCode({
            trackingCode:
              dto.hubToSellerShipmentMethod === 'COURIER'
                ? null
                : (dto.hubToSellerTrackingCode ??
                  existing.hubToSellerTrackingCode),
            shipmentMethod:
              dto.hubToSellerShipmentMethod ?? existing.hubToSellerShipmentMethod,
            courierName:
              dto.hubToSellerCourierName ?? existing.hubToSellerCourierName,
          })
        : existing.hubToSellerTrackingCode;
    const returnShipmentCompleted = isDirectHubReturnFlow
      ? Boolean(nextSellerTracking)
      : isExchangeReturnFlow
        ? Boolean(nextBuyerTracking && nextSellerTracking)
        : false;
    const mergedInspection = isExchangeReturnFlow
      ? {
          ...inspection,
          returnBuyerShipped: Boolean(nextBuyerTracking),
          returnSellerShipped: Boolean(nextSellerTracking),
          returnShipmentCompletedAt: returnShipmentCompleted
            ? (inspection?.['returnShipmentCompletedAt'] ??
              new Date().toISOString())
            : (inspection?.['returnShipmentCompletedAt'] ?? null),
        }
      : null;
    const nextStatus =
      isExchangeReturnFlow || isDirectHubReturnFlow
        ? returnShipmentCompleted
          ? OrderStatus.CANCELLED
          : OrderStatus.REJECTED_AT_HUB
        : OrderStatus.SHIPPED_TO_BUYER;

    let nextInspection: Prisma.InputJsonValue | undefined = mergedInspection
      ? (mergedInspection as Prisma.InputJsonValue)
      : undefined;
    if (
      existing.type === 'EXCHANGE' &&
      !isExchangeReturnFlow &&
      !isDirectHubReturnFlow
    ) {
      const legDeadline =
        await this.ordersService.computeBuyerConfirmDeadlineNow();
      const legDeadlineIso = legDeadline.toISOString();
      let patched =
        (nextInspection as Record<string, unknown> | undefined) ??
        (inspection as Record<string, unknown> | null) ??
        {};
      if (
        isFirstHubShipmentForLeg(
          shipmentProofCode({
            trackingCode: existing.hubToBuyerTrackingCode,
            shipmentMethod: existing.hubToBuyerShipmentMethod,
            courierName: existing.hubToBuyerCourierName,
          }),
          nextBuyerTracking ?? undefined,
        )
      ) {
        patched = mergeExchangeLegConfirmDeadline(
          patched,
          'BUYER',
          legDeadlineIso,
        );
      }
      if (
        isFirstHubShipmentForLeg(
          shipmentProofCode({
            trackingCode: existing.hubToSellerTrackingCode,
            shipmentMethod: existing.hubToSellerShipmentMethod,
            courierName: existing.hubToSellerCourierName,
          }),
          typeof nextSellerTracking === 'string'
            ? nextSellerTracking
            : undefined,
        )
      ) {
        patched = mergeExchangeLegConfirmDeadline(
          patched,
          'SELLER',
          legDeadlineIso,
        );
      }
      nextInspection = patched as Prisma.InputJsonValue;
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        hubToBuyerTrackingCode: isDirectHubReturnFlow
          ? existing.hubToBuyerTrackingCode
          : dto.hubToBuyerShipmentMethod === 'COURIER'
            ? null
            : dto.hubToBuyerTrackingCode,
        hubToSellerTrackingCode:
          existing.type === 'EXCHANGE' || isDirectHubReturnFlow
            ? dto.hubToSellerShipmentMethod === 'COURIER'
              ? null
              : dto.hubToSellerTrackingCode
            : undefined,
        ...(dto.hubToBuyerShipmentMethod
          ? {
              hubToBuyerShipmentMethod: dto.hubToBuyerShipmentMethod,
              hubToBuyerCourierName:
                dto.hubToBuyerShipmentMethod === 'COURIER'
                  ? dto.hubToBuyerCourierName
                  : null,
              hubToBuyerCourierPhone:
                dto.hubToBuyerShipmentMethod === 'COURIER'
                  ? dto.hubToBuyerCourierPhone
                  : null,
              hubToBuyerCourierPhoto:
                dto.hubToBuyerShipmentMethod === 'COURIER'
                  ? (dto.hubToBuyerCourierPhoto ?? null)
                  : null,
            }
          : {}),
        ...(dto.hubToSellerShipmentMethod
          ? {
              hubToSellerShipmentMethod: dto.hubToSellerShipmentMethod,
              hubToSellerCourierName:
                dto.hubToSellerShipmentMethod === 'COURIER'
                  ? dto.hubToSellerCourierName
                  : null,
              hubToSellerCourierPhone:
                dto.hubToSellerShipmentMethod === 'COURIER'
                  ? dto.hubToSellerCourierPhone
                  : null,
              hubToSellerCourierPhoto:
                dto.hubToSellerShipmentMethod === 'COURIER'
                  ? (dto.hubToSellerCourierPhoto ?? null)
                  : null,
            }
          : {}),
        status: nextStatus,
        ...(isDirectHubReturnFlow && returnShipmentCompleted
          ? {
              returnConfirmedAt: new Date(),
              cancelReason: [
                existing.cancelReason,
                `کد رهگیری مرجوع از هاب به فروشنده: ${nextSellerTracking}`,
                dto.note ? `توضیح: ${dto.note}` : null,
              ]
                .filter(Boolean)
                .join('\n'),
            }
          : {}),
        ...(nextInspection ? { exchangeHubInspection: nextInspection } : {}),
        ...(!isExchangeReturnFlow &&
        existing.type !== 'EXCHANGE' &&
        nextStatus === OrderStatus.SHIPPED_TO_BUYER &&
        !existing.buyerConfirmDeadline
          ? {
              buyerConfirmDeadline:
                await this.ordersService.computeBuyerConfirmDeadlineNow(),
            }
          : {}),
      },
    });
    if (
      nextStatus === OrderStatus.SHIPPED_TO_BUYER &&
      existing.type !== 'EXCHANGE'
    ) {
      await this.prisma.$transaction(async (tx) => {
        await this.earlyEscrow.tryTrustedShipmentRelease(tx, updated);
      });
    }

    const buyerNote =
      dto.note ??
      (dto.hubToBuyerShipmentMethod === 'COURIER'
        ? `مرسوله از هاب با ${courierSummary({
            courierName: dto.hubToBuyerCourierName,
            courierPhone: dto.hubToBuyerCourierPhone,
          })} ارسال شد.`
        : existing.type === 'EXCHANGE'
          ? 'مرسوله خروجی مربوط به شما از هاب ارسال شد و کد رهگیری ثبت گردید.'
          : 'مرسوله از هاب به مقصد شما ارسال شد و کد رهگیری ثبت گردید.');

    if (existing.type === 'EXCHANGE') {
      const buyerLegFirstShip = isFirstHubShipmentForLeg(
        shipmentProofCode({
          trackingCode: existing.hubToBuyerTrackingCode,
          shipmentMethod: existing.hubToBuyerShipmentMethod,
          courierName: existing.hubToBuyerCourierName,
        }),
        nextBuyerTracking ?? undefined,
      );
      const sellerLegFirstShip = isFirstHubShipmentForLeg(
        shipmentProofCode({
          trackingCode: existing.hubToSellerTrackingCode,
          shipmentMethod: existing.hubToSellerShipmentMethod,
          courierName: existing.hubToSellerCourierName,
        }),
        typeof nextSellerTracking === 'string' ? nextSellerTracking : undefined,
      );
      if (buyerLegFirstShip) {
        await this.operationalNotify.notifyExchangeHubOutboundShipped({
          orderId: id,
          buyerId: existing.buyerId,
          sellerId: existing.sellerId,
          listingId: existing.listingId,
          leg: 'TO_BUYER',
          status: nextStatus,
          trackingCode:
            dto.hubToBuyerShipmentMethod === 'COURIER'
              ? courierSummary({
                  courierName: dto.hubToBuyerCourierName,
                  courierPhone: dto.hubToBuyerCourierPhone,
                })
              : String(dto.hubToBuyerTrackingCode ?? '').trim(),
          note: dto.note,
          isReturn: isExchangeReturnFlow,
        });
      }
      if (sellerLegFirstShip) {
        await this.operationalNotify.notifyExchangeHubOutboundShipped({
          orderId: id,
          buyerId: existing.buyerId,
          sellerId: existing.sellerId,
          listingId: existing.listingId,
          leg: 'TO_SELLER',
          status: nextStatus,
          trackingCode:
            dto.hubToSellerShipmentMethod === 'COURIER'
              ? courierSummary({
                  courierName: dto.hubToSellerCourierName,
                  courierPhone: dto.hubToSellerCourierPhone,
                })
              : String(dto.hubToSellerTrackingCode ?? '').trim(),
          note: dto.note,
          isReturn: isExchangeReturnFlow,
        });
      }
    } else if (isDirectHubReturnFlow) {
      await this.operationalNotify.notifyDirectHubReturnShipped({
        orderId: id,
        buyerId: existing.buyerId,
        sellerId: existing.sellerId,
        listingId: existing.listingId,
        note:
          dto.note ??
          (dto.hubToSellerShipmentMethod === 'COURIER'
            ? `کالا از هاب با ${courierSummary({
                courierName: dto.hubToSellerCourierName,
                courierPhone: dto.hubToSellerCourierPhone,
              })} به آدرس فروشنده مرجوع شد.`
            : 'کالا از هاب به آدرس فروشنده مرجوع شد و کد رهگیری ثبت گردید.'),
      });
    } else {
      await this.operationalNotify.notifyShippedFromHubToBuyer({
        orderId: id,
        buyerId: existing.buyerId,
        sellerId: existing.sellerId,
        listingId: existing.listingId,
        note: buyerNote,
      });
    }

    // در مرجوعی معاوضه، به‌محض اینکه هر دو کد رهگیری برگشت از هاب ثبت شد،
    // سرکِ پرداخت‌شده باید فوراً از بلوکه طرف مقابل آزاد و به پرداخت‌کننده برگردد
    // (بدون هزینه کارشناسی). این کار قبلاً به تایید دریافت/تایمر موکول می‌شد.
    if (isExchangeReturnFlow && nextBuyerTracking && nextSellerTracking) {
      await this.prisma.$transaction(async (tx) => {
        const locked = await tx.order.findUnique({
          where: { id },
          select: {
            id: true,
            type: true,
            buyerId: true,
            sellerId: true,
            listingId: true,
            exchangeOfferId: true,
            verificationFee: true,
            exchangeHubInspection: true,
          },
        });
        if (!locked || locked.type !== 'EXCHANGE') return;

        const insp =
          (locked.exchangeHubInspection as Record<string, unknown> | null) ??
          {};
        if (
          insp['resolution'] !== 'RETURN_BOTH_TO_SENDERS' ||
          typeof insp['refundsReleasedAt'] === 'string'
        ) {
          return;
        }

        const offer = locked.exchangeOfferId
          ? await tx.exchangeOffer.findUnique({
              where: { id: locked.exchangeOfferId },
              select: { extraPayment: true, isPayerMe: true },
            })
          : null;
        const verificationFee = Number(locked.verificationFee || 0);
        const extra = Number(offer?.extraPayment || 0);
        const buyerShare = verificationFee + (offer?.isPayerMe ? extra : 0);
        const sellerShare = verificationFee + (!offer?.isPayerMe ? extra : 0);
        const buyerRefundable = Math.max(0, buyerShare - verificationFee);
        const sellerRefundable = Math.max(0, sellerShare - verificationFee);

        if (offer?.isPayerMe && buyerRefundable > 0) {
          await this.walletService.refundExchangeExtraOnCancel(tx, {
            buyerId: locked.buyerId,
            sellerId: locked.sellerId,
            listingId: locked.listingId,
            orderId: locked.id,
            isPayerMe: true,
            buyerRefundable,
            sellerRefundable: 0,
          });
        }

        if (!offer?.isPayerMe && sellerRefundable > 0) {
          await this.walletService.refundExchangeExtraOnCancel(tx, {
            buyerId: locked.buyerId,
            sellerId: locked.sellerId,
            listingId: locked.listingId,
            orderId: locked.id,
            isPayerMe: false,
            buyerRefundable: 0,
            sellerRefundable,
          });
        }

        await tx.order.update({
          where: { id: locked.id },
          data: {
            exchangeHubInspection: {
              ...insp,
              refundsReleasedAt: new Date().toISOString(),
            } as Prisma.InputJsonValue,
          },
        });
      });
    }

    if (isDirectHubReturnFlow && returnShipmentCompleted) {
      await this.prisma.$transaction(async (tx) => {
        const locked = await tx.order.findUnique({
          where: { id },
          select: {
            id: true,
            type: true,
            status: true,
            buyerId: true,
            sellerId: true,
            listingId: true,
            totalAmount: true,
            sellerRevenue: true,
            cancelReason: true,
            tradeReputationAt: true,
          },
        });
        if (
          !locked ||
          locked.type === 'EXCHANGE' ||
          locked.status !== OrderStatus.CANCELLED
        ) {
          return;
        }

        await this.walletService.refundDirectOrderEscrowOnCancel(tx, {
          orderId: locked.id,
          listingId: locked.listingId,
          buyerId: locked.buyerId,
          sellerId: locked.sellerId,
          totalAmount: Number(locked.totalAmount || 0),
          sellerRevenue: Number(locked.sellerRevenue || 0),
          cancelReason:
            locked.cancelReason?.trim() ||
            'رد کارشناسی؛ مرجوع از هاب به فروشنده',
          refundReason: 'hub-inspection-rejected-return',
        });

        await this.orderReputation.recordTerminalOutcome(
          tx,
          {
            id: locked.id,
            buyerId: locked.buyerId,
            sellerId: locked.sellerId,
            tradeReputationAt: locked.tradeReputationAt,
          },
          OrderStatus.REJECTED_AT_HUB,
          'FAILURE',
          { failurePenalizeUserIds: [locked.sellerId] },
        );

        const rejectReason =
          locked.cancelReason?.trim() || 'رد کارشناسی؛ مرجوع از هاب به فروشنده';
        const listingRow = await tx.listing.findUnique({
          where: { id: locked.listingId },
          select: { title: true },
        });
        await this.listingCommand.rejectAfterTradeFailure(tx, {
          listingId: locked.listingId,
          sellerId: locked.sellerId,
          listingTitle: listingRow?.title ?? 'کالا',
          rejectionReason: rejectReason,
          source: 'hub-inspection',
          orderId: locked.id,
        });
      });
    }
    return updated;
  }

  async setTrackingCode(id: string, trackingCode: string) {
    const existing = await this.prisma.order.findUnique({
      where: { id },
      select: { id: true, buyerId: true, sellerId: true },
    });
    if (!existing) throw new NotFoundException('سفارش یافت نشد');

    const order = await this.prisma.order.update({
      where: { id },
      data: { trackingCode },
    });

    const message = `کد رهگیری سفارش شما: ${trackingCode}`;
    await this.dispatchHubNotifications([
      {
        userId: existing.buyerId,
        type: NotificationType.ORDER_STATUS_CHANGED,
        title: 'کد رهگیری ثبت شد',
        message,
        meta: { orderId: id, trackingCode } as Prisma.InputJsonValue,
      },
    ]);
    return order;
  }

  async setParticipantShipping(id: string, dto: SetParticipantShippingDto) {
    const existing = await this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        type: true,
        buyerId: true,
        sellerId: true,
        trackingCode: true,
        sellerTrackingCode: true,
      },
    });
    if (!existing) throw new NotFoundException('سفارش یافت نشد');
    if (!dto.sellerTrackingCode && !dto.buyerTrackingCode) {
      throw new BadRequestException('حداقل یک کد رهگیری باید ثبت شود');
    }
    if (existing.type !== 'EXCHANGE' && dto.buyerTrackingCode) {
      throw new BadRequestException(
        'کد رهگیری خریدار فقط برای سفارش‌های معاوضه قابل ثبت است',
      );
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        trackingCode: dto.sellerTrackingCode ?? existing.trackingCode,
        sellerTrackingCode:
          existing.type === 'EXCHANGE'
            ? (dto.buyerTrackingCode ?? existing.sellerTrackingCode)
            : existing.sellerTrackingCode,
      },
    });

    const buyerMsgParts = [
      dto.sellerTrackingCode
        ? `کد رهگیری ارسال فروشنده: ${dto.sellerTrackingCode}`
        : null,
      existing.type === 'EXCHANGE' && dto.buyerTrackingCode
        ? `کد رهگیری ارسال شما: ${dto.buyerTrackingCode}`
        : null,
      dto.buyerNote ? `توضیح برای شما: ${dto.buyerNote}` : null,
    ].filter(Boolean);
    const sellerMsgParts = [
      dto.sellerTrackingCode
        ? `کد رهگیری ارسال شما: ${dto.sellerTrackingCode}`
        : null,
      existing.type === 'EXCHANGE' && dto.buyerTrackingCode
        ? `کد رهگیری ارسال خریدار: ${dto.buyerTrackingCode}`
        : null,
      dto.sellerNote ? `توضیح برای شما: ${dto.sellerNote}` : null,
    ].filter(Boolean);

    await this.dispatchHubNotifications([
      {
        userId: existing.buyerId,
        type: NotificationType.ORDER_STATUS_CHANGED,
        title: 'به‌روزرسانی اطلاعات ارسال',
        message: buyerMsgParts.length
          ? buyerMsgParts.join(' | ')
          : 'اطلاعات ارسال سفارش به‌روزرسانی شد.',
        meta: {
          orderId: id,
          sellerTrackingCode: dto.sellerTrackingCode ?? null,
          buyerTrackingCode: dto.buyerTrackingCode ?? null,
          buyerNote: dto.buyerNote ?? null,
          audience: 'BUYER',
          role: 'BUYER',
        } as Prisma.InputJsonValue,
      },
      {
        userId: existing.sellerId,
        type: NotificationType.ORDER_STATUS_CHANGED,
        title: 'به‌روزرسانی اطلاعات ارسال',
        message: sellerMsgParts.length
          ? sellerMsgParts.join(' | ')
          : 'اطلاعات ارسال سفارش به‌روزرسانی شد.',
        meta: {
          orderId: id,
          sellerTrackingCode: dto.sellerTrackingCode ?? null,
          buyerTrackingCode: dto.buyerTrackingCode ?? null,
          sellerNote: dto.sellerNote ?? null,
          audience: 'SELLER',
          role: 'SELLER',
        } as Prisma.InputJsonValue,
      },
    ]);

    return updated;
  }

  async setExchangeHubReceipt(id: string, dto: SetExchangeHubReceiptDto) {
    const existing = await this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        type: true,
        status: true,
        buyerId: true,
        sellerId: true,
        listingId: true,
        trackingCode: true,
        sellerTrackingCode: true,
        shipmentMethod: true,
        courierName: true,
        buyerShipmentMethod: true,
        buyerCourierName: true,
        exchangeHubInspection: true,
      },
    });
    if (!existing) throw new NotFoundException('سفارش یافت نشد');
    if (existing.type !== 'EXCHANGE') {
      throw new BadRequestException(
        'این عملیات فقط برای سفارش معاوضه مجاز است',
      );
    }
    if (
      existing.status !== OrderStatus.SHIPPED_TO_HUB &&
      existing.status !== OrderStatus.RECEIVED_AT_HUB &&
      existing.status !== OrderStatus.CHECKING_AT_HUB
    ) {
      throw new BadRequestException(
        'سفارش در وضعیت مناسب برای ثبت دریافت مرسوله در هاب نیست',
      );
    }
    if (dto.received) {
      if (
        dto.side === 'LISTING' &&
        !existing.trackingCode?.trim() &&
        !(existing.shipmentMethod === 'COURIER' && existing.courierName)
      ) {
        throw new BadRequestException(
          'تا ثبت ارسال فروشنده، امکان ثبت دریافت کالای آگهی در هاب نیست',
        );
      }
      if (
        dto.side === 'OFFER' &&
        !existing.sellerTrackingCode?.trim() &&
        !(
          existing.buyerShipmentMethod === 'COURIER' && existing.buyerCourierName
        )
      ) {
        throw new BadRequestException(
          'تا ثبت ارسال خریدار، امکان ثبت دریافت کالای پیشنهادی در هاب نیست',
        );
      }
    }

    const prev =
      (existing.exchangeHubInspection as Record<string, unknown> | null) ?? {};
    const wasListingReceived = Boolean(prev['sellerReceivedAtHub']);
    const wasOfferReceived = Boolean(prev['buyerReceivedAtHub']);
    const next = {
      ...prev,
      sellerReceivedAtHub:
        dto.side === 'LISTING'
          ? dto.received
          : wasListingReceived,
      buyerReceivedAtHub:
        dto.side === 'OFFER'
          ? dto.received
          : wasOfferReceived,
    };
    const bothReceived =
      Boolean(next.sellerReceivedAtHub) && Boolean(next.buyerReceivedAtHub);
    const targetStatus =
      existing.status === OrderStatus.CHECKING_AT_HUB
        ? OrderStatus.CHECKING_AT_HUB
        : bothReceived
          ? OrderStatus.RECEIVED_AT_HUB
          : OrderStatus.SHIPPED_TO_HUB;

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        status: targetStatus,
        exchangeHubInspection: next as Prisma.InputJsonValue,
      },
    });

    const isNewSideReceipt =
      dto.received &&
      ((dto.side === 'LISTING' && !wasListingReceived) ||
        (dto.side === 'OFFER' && !wasOfferReceived));
    if (isNewSideReceipt) {
      await this.operationalNotify.notifyExchangeHubItemReceived({
        orderId: id,
        buyerId: existing.buyerId,
        sellerId: existing.sellerId,
        listingId: existing.listingId,
        side: dto.side,
        bothReceived,
        status: targetStatus,
      });
    }

    return updated;
  }
}
