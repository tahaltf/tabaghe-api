import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  AuctionSettlementStatus,
  AuctionStatus,
  ExchangeOfferStatus,
  NotificationType,
  OrderStatus,
  OrderType,
} from '@prisma/client';
import {
  DEADLINE_REMINDER_ACTION_SETTING_KEY,
  DEADLINE_REMINDER_SETTING_KEYS,
  DEFAULT_DEADLINE_REMINDER_MINUTES,
  MAX_DEADLINE_REMINDER_MINUTES,
  type DeadlineReminderAction,
} from '../../common/deadline-reminder-settings';
import {
  formatLessThanRemainingFa,
  formatRemainingDurationFa,
} from '../../common/format-remaining-duration-fa.util';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { NotificationService } from './notification.service';

type ReminderAction = DeadlineReminderAction;

const AWAITING_SHIPMENT_STATUSES: OrderStatus[] = [
  OrderStatus.PAID,
  OrderStatus.AWAITING_SHIPMENT_TO_HUB,
];

@Injectable()
export class DeadlineReminderService {
  private readonly logger = new Logger(DeadlineReminderService.name);
  private static readonly DEFAULT_EXCHANGE_PAYMENT_DEADLINE_MINUTES = 24 * 60;
  private static readonly DEFAULT_EXCHANGE_SHIP_DEADLINE_MINUTES = 48 * 60;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async runDeadlineReminders(): Promise<void> {
    try {
      const reminderWindows = await this.loadReminderWindowMinutesByAction();
      await this.processExchangePaymentReminders(
        reminderWindows.exchange_payment,
      );
      await this.processExchangeShipmentReminders(
        reminderWindows.exchange_shipment,
      );
      await this.processSellerShipmentReminders(
        reminderWindows.order_seller_shipment,
      );
      await this.processAuctionPaymentReminders(
        reminderWindows.auction_payment,
      );
    } catch (err) {
      this.logger.error(
        'Deadline reminder job failed',
        err instanceof Error ? err.stack : undefined,
      );
    }
  }

  private parsePositiveMinutes(raw: string | null | undefined): number | null {
    const parsed = Number(String(raw ?? '').trim());
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return Math.min(MAX_DEADLINE_REMINDER_MINUTES, Math.floor(parsed));
  }

  private async loadReminderWindowMinutesByAction(): Promise<
    Record<ReminderAction, number>
  > {
    const keys = [
      ...Object.values(DEADLINE_REMINDER_ACTION_SETTING_KEY),
      DEADLINE_REMINDER_SETTING_KEYS.defaultMinutes,
      DEADLINE_REMINDER_SETTING_KEYS.legacyHours,
    ];
    const rows = await this.prisma.systemSetting.findMany({
      where: { key: { in: keys } },
      select: { key: true, value: true },
    });
    const byKey = new Map(rows.map((r) => [r.key, r.value]));

    const defaultMinutes =
      this.parsePositiveMinutes(
        byKey.get(DEADLINE_REMINDER_SETTING_KEYS.defaultMinutes),
      ) ??
      (() => {
        const legacyHours = Number(
          byKey.get(DEADLINE_REMINDER_SETTING_KEYS.legacyHours) ?? '',
        );
        if (Number.isFinite(legacyHours) && legacyHours > 0) {
          return Math.min(MAX_DEADLINE_REMINDER_MINUTES, Math.floor(legacyHours * 60));
        }
        return null;
      })() ??
      DEFAULT_DEADLINE_REMINDER_MINUTES;

    const resolve = (action: ReminderAction): number =>
      this.parsePositiveMinutes(
        byKey.get(DEADLINE_REMINDER_ACTION_SETTING_KEY[action]),
      ) ?? defaultMinutes;

    return {
      exchange_payment: resolve('exchange_payment'),
      exchange_shipment: resolve('exchange_shipment'),
      order_seller_shipment: resolve('order_seller_shipment'),
      auction_payment: resolve('auction_payment'),
    };
  }

  private async getExchangePaymentDeadlineMinutes(): Promise<number> {
    const minutesRow = await this.prisma.systemSetting.findUnique({
      where: { key: 'EXCHANGE_PAYMENT_DEADLINE_MINUTES' },
    });
    if (minutesRow?.value?.trim()) {
      const parsed = Number(minutesRow.value);
      if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    }
    const hoursRow = await this.prisma.systemSetting.findUnique({
      where: { key: 'EXCHANGE_NO_PAYMENT_TIMEOUT_HOURS' },
    });
    const hours = Number(hoursRow?.value ?? '');
    if (Number.isFinite(hours) && hours > 0) return Math.floor(hours * 60);
    return DeadlineReminderService.DEFAULT_EXCHANGE_PAYMENT_DEADLINE_MINUTES;
  }

  private isInReminderWindow(deadline: Date, windowMinutes: number): boolean {
    const now = Date.now();
    const end = deadline.getTime();
    const windowMs = windowMinutes * 60 * 1000;
    return end > now && end <= now + windowMs;
  }

  private formatDeadlineFa(deadline: Date): string {
    return deadline.toLocaleString('fa-IR', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'Asia/Tehran',
    });
  }

  private reminderSentKey(
    userId: string,
    action: ReminderAction,
    entityId: string,
  ): string {
    return `DEADLINE_REMINDER_SENT:${userId}:${action}:${entityId}`;
  }

  private async hasReminderBeenSent(
    userId: string,
    action: ReminderAction,
    entityId: string,
  ): Promise<boolean> {
    const sentKey = this.reminderSentKey(userId, action, entityId);
    const marked = await this.prisma.systemSetting.findUnique({
      where: { key: sentKey },
      select: { key: true },
    });
    if (marked) return true;

    const existing = await this.prisma.notification.findFirst({
      where: {
        userId,
        type: NotificationType.ACTION_DEADLINE_REMINDER,
        meta: {
          path: ['reminderAction'],
          equals: action,
        },
        AND: {
          meta: {
            path: ['entityId'],
            equals: entityId,
          },
        },
      },
      select: { id: true },
    });
    return Boolean(existing);
  }

  private async markReminderSent(
    userId: string,
    action: ReminderAction,
    entityId: string,
  ): Promise<void> {
    const key = this.reminderSentKey(userId, action, entityId);
    await this.prisma.systemSetting.upsert({
      where: { key },
      create: {
        key,
        value: new Date().toISOString(),
        description: 'Deadline reminder dispatched (in-app and/or SMS)',
      },
      update: { value: new Date().toISOString() },
    });
  }

  private remainingUntilDeadline(
    deadline: Date,
    now = Date.now(),
  ): { lessThanText: string; hoursLeft: number; timeLeftFa: string } {
    const distance = deadline.getTime() - now;
    return {
      lessThanText: formatLessThanRemainingFa(distance),
      hoursLeft: Math.max(1, Math.ceil(distance / (60 * 60 * 1000))),
      timeLeftFa: formatRemainingDurationFa(distance) || '۱ دقیقه',
    };
  }

  private async sendDeadlineReminder(params: {
    userId: string;
    action: ReminderAction;
    entityId: string;
    listingId?: string;
    title: string;
    message: string;
    deadlineAt: Date;
    hoursLeft: number;
    timeLeftFa: string;
    actionLabel: string;
  }): Promise<void> {
    if (
      await this.hasReminderBeenSent(
        params.userId,
        params.action,
        params.entityId,
      )
    ) {
      return;
    }

    const recipientRole = params.entityId.endsWith(':buyer')
      ? 'BUYER'
      : params.entityId.endsWith(':seller')
        ? 'SELLER'
        : undefined;
    const phaseKey = recipientRole
      ? `${params.action}_${recipientRole}`
      : params.action;
    const { dispatched } = await this.notificationService.createUserOperational({
      userId: params.userId,
      type: NotificationType.ACTION_DEADLINE_REMINDER,
      title: params.title,
      message: params.message,
      recipientRole,
      meta: {
        reminderAction: params.action,
        entityId: params.entityId,
        listingId: params.listingId,
        deadlineAt: params.deadlineAt.toISOString(),
        hoursLeft: params.hoursLeft,
        timeLeftFa: params.timeLeftFa,
        actionLabel: params.actionLabel,
        deadlineFa: this.formatDeadlineFa(params.deadlineAt),
        phase: params.action,
        phaseKey,
        ...(recipientRole ? { role: recipientRole, audience: recipientRole } : {}),
      },
    });

    if (dispatched) {
      await this.markReminderSent(
        params.userId,
        params.action,
        params.entityId,
      );
    }
  }

  private async processExchangePaymentReminders(
    windowMinutes: number,
  ): Promise<void> {
    const paymentDeadlineMinutes =
      await this.getExchangePaymentDeadlineMinutes();
    const feeRow = await this.prisma.systemSetting.findUnique({
      where: { key: 'VERIFICATION_FEE' },
    });
    const defaultVerificationFee = Number(feeRow?.value || 250_000) || 250_000;

    const offers = await this.prisma.exchangeOffer.findMany({
      where: { status: ExchangeOfferStatus.ACCEPTED },
      include: {
        listing: { select: { id: true, title: true, authorId: true } },
      },
    });

    const now = Date.now();

    for (const offer of offers) {
      const deadline = new Date(
        new Date(offer.updatedAt).getTime() +
          paymentDeadlineMinutes * 60 * 1000,
      );
      if (!this.isInReminderWindow(deadline, windowMinutes)) continue;

      const order = await this.prisma.order.findFirst({
        where: { exchangeOfferId: offer.id },
        select: {
          id: true,
          status: true,
          totalAmount: true,
          verificationFee: true,
          shippingAddress: true,
          sellerShippingAddress: true,
        },
      });

      if (
        order &&
        order.status !== OrderStatus.AWAITING_PAYMENT &&
        order.status !== OrderStatus.PENDING
      ) {
        continue;
      }

      const verificationFee = Number(
        order?.verificationFee || defaultVerificationFee,
      );
      const extra = Number(offer.extraPayment || 0);
      const buyerShare = verificationFee + (offer.isPayerMe ? extra : 0);
      const sellerShare = verificationFee + (!offer.isPayerMe ? extra : 0);
      const expectedTotal = buyerShare + sellerShare;
      const currentTotal = Number(order?.totalAmount || 0);

      const buyerPaid =
        !!order && Boolean(order.shippingAddress) && currentTotal >= buyerShare;
      const sellerPaid =
        !!order &&
        Boolean(order.sellerShippingAddress) &&
        currentTotal >= expectedTotal;

      const { lessThanText, timeLeftFa, hoursLeft } =
        this.remainingUntilDeadline(deadline, now);
      const listingTitle = offer.listing?.title ?? 'معاوضه';
      const listingId = offer.listingId;
      const entityId = order?.id ?? offer.id;

      if (!buyerPaid) {
        await this.sendDeadlineReminder({
          userId: offer.offererId,
          action: 'exchange_payment',
          entityId: `${entityId}:buyer`,
          listingId,
          title: 'یادآوری: مهلت پرداخت معاوضه',
          message: `برای «${listingTitle}» ${lessThanText} تا پایان مهلت پرداخت سهم شما باقی مانده. لطفاً هرچه زودتر پرداخت را تکمیل کنید.`,
          deadlineAt: deadline,
          hoursLeft,
          timeLeftFa,
          actionLabel: 'پرداخت معاوضه',
        });
      }

      if (!sellerPaid && offer.listing?.authorId) {
        await this.sendDeadlineReminder({
          userId: offer.listing.authorId,
          action: 'exchange_payment',
          entityId: `${entityId}:seller`,
          listingId,
          title: 'یادآوری: مهلت پرداخت معاوضه',
          message: `برای «${listingTitle}» ${lessThanText} تا پایان مهلت پرداخت سهم شما باقی مانده. لطفاً هرچه زودتر پرداخت را تکمیل کنید.`,
          deadlineAt: deadline,
          hoursLeft,
          timeLeftFa,
          actionLabel: 'پرداخت معاوضه',
        });
      }
    }
  }

  private async processExchangeShipmentReminders(
    windowMinutes: number,
  ): Promise<void> {
    const orders = await this.prisma.order.findMany({
      where: {
        type: OrderType.EXCHANGE,
        status: { in: AWAITING_SHIPMENT_STATUSES },
        shippingDeadline: { not: null },
      },
      include: {
        listing: { select: { id: true, title: true } },
      },
    });

    const now = Date.now();

    for (const order of orders) {
      const deadline = order.shippingDeadline!;
      if (!this.isInReminderWindow(deadline, windowMinutes)) continue;

      const { lessThanText, timeLeftFa, hoursLeft } =
        this.remainingUntilDeadline(deadline, now);
      const listingTitle = order.listing?.title ?? 'معاوضه';

      if (
        !order.trackingCode &&
        !(order.shipmentMethod === 'COURIER' && order.courierName)
      ) {
        await this.sendDeadlineReminder({
          userId: order.sellerId,
          action: 'exchange_shipment',
          entityId: `${order.id}:seller`,
          listingId: order.listingId,
          title: 'یادآوری: مهلت ارسال به هاب',
          message: `برای معاوضه «${listingTitle}» ${lessThanText} تا پایان مهلت ثبت ارسال کالای شما باقی مانده.`,
          deadlineAt: deadline,
          hoursLeft,
          timeLeftFa,
          actionLabel: 'ارسال به هاب',
        });
      }

      if (
        !order.sellerTrackingCode &&
        !(order.buyerShipmentMethod === 'COURIER' && order.buyerCourierName)
      ) {
        await this.sendDeadlineReminder({
          userId: order.buyerId,
          action: 'exchange_shipment',
          entityId: `${order.id}:buyer`,
          listingId: order.listingId,
          title: 'یادآوری: مهلت ارسال به هاب',
          message: `برای معاوضه «${listingTitle}» ${lessThanText} تا پایان مهلت ثبت ارسال کالای شما باقی مانده.`,
          deadlineAt: deadline,
          hoursLeft,
          timeLeftFa,
          actionLabel: 'ارسال به هاب',
        });
      }
    }
  }

  private async processSellerShipmentReminders(
    windowMinutes: number,
  ): Promise<void> {
    const orders = await this.prisma.order.findMany({
      where: {
        type: { in: [OrderType.DIRECT, OrderType.AUCTION] },
        status: { in: AWAITING_SHIPMENT_STATUSES },
        shippingDeadline: { not: null },
        OR: [
          { trackingCode: null, shipmentMethod: { not: 'COURIER' } },
          { trackingCode: null, shipmentMethod: null },
        ],
      },
      include: {
        listing: { select: { id: true, title: true } },
      },
    });

    const now = Date.now();

    for (const order of orders) {
      const deadline = order.shippingDeadline!;
      if (!this.isInReminderWindow(deadline, windowMinutes)) continue;

      const { lessThanText, timeLeftFa, hoursLeft } =
        this.remainingUntilDeadline(deadline, now);
      const listingTitle = order.listing?.title ?? 'سفارش';

      await this.sendDeadlineReminder({
        userId: order.sellerId,
        action: 'order_seller_shipment',
        entityId: order.id,
        listingId: order.listingId,
        title: 'یادآوری: مهلت ارسال سفارش',
        message: `برای «${listingTitle}» ${lessThanText} تا پایان مهلت ثبت کد رهگیری و ارسال باقی مانده.`,
        deadlineAt: deadline,
        hoursLeft,
        timeLeftFa,
        actionLabel: 'ارسال کالا',
      });
    }
  }

  private async processAuctionPaymentReminders(
    windowMinutes: number,
  ): Promise<void> {
    const now = new Date();
    const windowEnd = new Date(now.getTime() + windowMinutes * 60 * 1000);

    const auctions = await this.prisma.listingAuction.findMany({
      where: {
        status: AuctionStatus.FINISHED,
        settlementStatus: AuctionSettlementStatus.PENDING,
        paymentDeadline: { gt: now, lte: windowEnd },
        highestBidderId: { not: null },
      },
      include: {
        listing: { select: { id: true, title: true } },
      },
    });

    for (const auction of auctions) {
      if (!auction.highestBidderId || !auction.paymentDeadline) continue;

      const hasCompletedPayment = await this.prisma.order.findFirst({
        where: {
          listingId: auction.listingId,
          buyerId: auction.highestBidderId,
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.PENDING,
              OrderStatus.AWAITING_PAYMENT,
            ],
          },
        },
        select: { id: true },
      });
      if (hasCompletedPayment) continue;

      const deadline = auction.paymentDeadline;
      const { lessThanText, timeLeftFa, hoursLeft } =
        this.remainingUntilDeadline(deadline);
      const listingTitle = auction.listing?.title ?? 'مزایده';

      await this.sendDeadlineReminder({
        userId: auction.highestBidderId,
        action: 'auction_payment',
        entityId: auction.listingId,
        listingId: auction.listingId,
        title: 'یادآوری: مهلت پرداخت مزایده',
        message: `شما برنده «${listingTitle}» هستید. ${lessThanText} تا پایان مهلت پرداخت باقی مانده.`,
        deadlineAt: deadline,
        hoursLeft,
        timeLeftFa,
        actionLabel: 'پرداخت مزایده',
      });
    }
  }
}
