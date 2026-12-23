import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  NotificationType,
  Prisma,
  RepairRequestStatus,
  WalletTransactionStatus,
  WalletTransactionType,
} from '@prisma/client';
import { existsSync, unlink } from 'fs';
import { join } from 'path';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';
import { PaymentsService } from '../payments/payments.service';
import {
  ConfirmReturnDeliveryDto,
  ConfirmRepairResultDto,
  SelectRepairSlotDto,
  ShipRepairDto,
  SubmitRepairDto,
  RepairPayDto,
} from './dto/repair.dto';
import { ShipmentCityService } from '../orders/shipment-city.service';
import {
  assertCourierFields,
  assertPostalTracking,
  resolveShipmentMethod,
} from '../../common/shipping/courier-input.util';

const PROCESS_CWD_UPLOADS = join(process.cwd(), 'uploads');
const USER_SHIPPING_NOTE_MARK = '[USER_SHIPPING_NOTE]';
const ADMIN_RETURN_NOTE_MARK = '[ADMIN_RETURN_NOTE]';
const ADMIN_RETURN_PICKUP_TIME_MARK = '[ADMIN_RETURN_PICKUP_TIME]';
const ADMIN_RETURN_PICKUP_SLOTS_MARK = '[ADMIN_RETURN_PICKUP_SLOTS]';
const USER_RETURN_PICKUP_TIME_MARK = '[USER_RETURN_PICKUP_TIME]';
const INTERNAL_PROFIT_MARK = '[INTERNAL_PROFIT]';

@Injectable()
export class RepairService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly paymentsService: PaymentsService,
    private readonly shipmentCity: ShipmentCityService,
  ) {}

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private genTrackingCode() {
    return `REP-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
  }

  private parseKeepList(raw?: string): string[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((x) => typeof x === 'string')
        : [];
    } catch {
      // fall back to comma-separated values
      return raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  private deleteFile(relPath: string) {
    if (!relPath) return;
    try {
      const safe = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const full = join(PROCESS_CWD_UPLOADS, safe.replace(/^uploads\//, ''));
      if (existsSync(full)) unlink(full, () => undefined);
    } catch {
      /* non-fatal */
    }
  }

  private async ensureOwnership(userId: string, repairId: string) {
    const repair = await this.prisma.repairRequest.findUnique({
      where: { id: repairId },
    });
    if (!repair) throw new NotFoundException('درخواست تعمیر یافت نشد');
    if (repair.userId !== userId) throw new ForbiddenException('عدم دسترسی');
    return repair;
  }

  private async resolveRepairDeviceType(raw: string): Promise<string> {
    const input = (raw || '').trim();
    if (!input) throw new BadRequestException('نوع کالا الزامی است');

    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: 'REPAIR_ALLOWED_CATEGORY_IDS' },
      select: { value: true },
    });

    if (!setting?.value?.trim()) {
      throw new BadRequestException(
        'دسته‌بندی مجاز تعمیرات توسط ادمین تنظیم نشده است',
      );
    }

    let allowedIds: string[] = [];
    try {
      const parsed = JSON.parse(setting.value);
      if (Array.isArray(parsed)) {
        allowedIds = parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      allowedIds = [];
    }

    if (!allowedIds.length) {
      throw new BadRequestException(
        'هیچ دسته‌بندی مجاز تعمیراتی فعال نشده است',
      );
    }

    const where: Prisma.CategoryWhereInput =
      allowedIds.length > 0
        ? {
            OR: [{ id: { in: allowedIds } }, { parentId: { in: allowedIds } }],
          }
        : {};

    const categories = await this.prisma.category.findMany({
      where,
      select: {
        id: true,
        title: true,
        parent: { select: { title: true } },
      },
    });

    const byId = categories.find((c) => c.id === input);
    if (byId)
      return byId.parent ? `${byId.parent.title} / ${byId.title}` : byId.title;

    const byTitle = categories.find((c) => c.title === input);
    if (byTitle)
      return byTitle.parent
        ? `${byTitle.parent.title} / ${byTitle.title}`
        : byTitle.title;

    throw new BadRequestException(
      'دسته‌بندی انتخاب‌شده برای تعمیرات معتبر نیست',
    );
  }

  private async notifyOwner(
    userId: string,
    trackingCode: string,
    title: string,
    message: string,
    meta?: Record<string, unknown>,
  ) {
    try {
      await this.notifications.create({
        userId,
        type: NotificationType.REPAIR_STATUS_CHANGED,
        title,
        message,
        meta: { trackingCode, ...meta },
      });
    } catch {
      /* non-fatal */
    }
  }

  private appendTaggedNote(
    base: string | null | undefined,
    marker: string,
    text?: string | null,
  ): string | null {
    const current = (base ?? '').trim();
    const note = (text ?? '').trim();
    if (!note) return current || null;
    const cleaned = current
      .split('\n')
      .filter((line) => !line.trim().startsWith(marker))
      .join('\n')
      .trim();
    return [cleaned, `${marker} ${note}`].filter(Boolean).join('\n\n').trim();
  }

  private extractTaggedNote(
    text: string | null | undefined,
    marker: string,
  ): string | null {
    const raw = (text ?? '')
      .split('\n')
      .find((line) => line.trim().startsWith(marker));
    if (!raw) return null;
    const extracted = raw.trim().slice(marker.length).trim();
    if (!extracted) return null;
    // Sometimes client payloads may prepend field labels (e.g. "note:", "message:")
    // into text notes. Strip known key prefixes before exposing to user.
    const normalized = extracted
      .replace(/^(note|message|text|adminNote)\s*[:=]\s*/i, '')
      .trim();
    return normalized || null;
  }

  private stripTaggedNotes(text: string | null | undefined): string | null {
    const cleaned = (text ?? '')
      .split('\n')
      .filter((line) => {
        const t = line.trim();
        return (
          !t.startsWith(USER_SHIPPING_NOTE_MARK) &&
          !t.startsWith(ADMIN_RETURN_NOTE_MARK) &&
          !t.startsWith(ADMIN_RETURN_PICKUP_TIME_MARK) &&
          !t.startsWith(ADMIN_RETURN_PICKUP_SLOTS_MARK) &&
          !t.startsWith(USER_RETURN_PICKUP_TIME_MARK) &&
          !t.startsWith(INTERNAL_PROFIT_MARK)
        );
      })
      .join('\n')
      .trim();
    return cleaned || null;
  }

  // ---------------------------------------------------------------------------
  // Create repair
  // ---------------------------------------------------------------------------

  async submit(
    userId: string,
    dto: SubmitRepairDto,
    imageFiles: Express.Multer.File[] = [],
    videoFiles: Express.Multer.File[] = [],
  ) {
    if (imageFiles.length > 6)
      throw new BadRequestException('حداکثر ۶ عکس مجاز است');
    if (videoFiles.length > 2)
      throw new BadRequestException('حداکثر ۲ ویدیو مجاز است');

    const images = imageFiles.map((f) => f.filename);
    const videos = videoFiles.map((f) => f.filename);

    const normalizedDeviceType = await this.resolveRepairDeviceType(
      dto.deviceType,
    );

    // trackingCode is unique; in the rare event of collision, retry a few times.
    let repair: {
      id: string;
      trackingCode: string;
      status: RepairRequestStatus;
    } & Record<string, any>;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        repair = await this.prisma.repairRequest.create({
          data: {
            userId,
            trackingCode: this.genTrackingCode(),
            deviceType: normalizedDeviceType,
            brand: dto.brand,
            model: dto.model,
            description: dto.description,
            images,
            videos,
            status: RepairRequestStatus.PENDING_REVIEW,
          },
        });
        break;
      } catch (e: any) {
        const isUnique = typeof e?.code === 'string' && e.code === 'P2002';
        if (!isUnique || attempt === 4) throw e;
      }
    }

    await this.notifyOwner(
      userId,
      repair.trackingCode,
      'درخواست تعمیر ثبت شد',
      `درخواست شما با کد پیگیری ${repair.trackingCode} ثبت شد و در حال بررسی است.`,
      { repairId: repair.id, status: repair.status },
    );

    void this.notifications
      .notifyAdminPersonnel({
        type: NotificationType.ADMIN_ALERT_NEW_REPAIR,
        title: 'درخواست تعمیر جدید',
        message: `درخواست تعمیر با کد ${repair.trackingCode} ثبت شد.`,
        meta: {
          repairId: repair.id,
          trackingCode: repair.trackingCode,
          userId,
        },
      })
      .catch(() => undefined);

    return repair;
  }

  // ---------------------------------------------------------------------------
  // Edit (only allowed while PENDING_REVIEW or REJECTED)
  // ---------------------------------------------------------------------------

  async edit(
    userId: string,
    repairId: string,
    dto: SubmitRepairDto,
    imageFiles: Express.Multer.File[] = [],
    videoFiles: Express.Multer.File[] = [],
  ) {
    const repair = await this.ensureOwnership(userId, repairId);
    const editable: RepairRequestStatus[] = [
      RepairRequestStatus.PENDING_REVIEW,
      RepairRequestStatus.REJECTED,
    ];
    if (!editable.includes(repair.status)) {
      throw new BadRequestException('درخواست در این وضعیت قابل ویرایش نیست');
    }

    const keepImages = this.parseKeepList(dto.keepImages);
    const keepVideos = this.parseKeepList(dto.keepVideos);

    // delete removed ones
    for (const old of repair.images) {
      if (!keepImages.includes(old)) this.deleteFile(`repairs/images/${old}`);
    }
    for (const old of repair.videos) {
      if (!keepVideos.includes(old)) this.deleteFile(`repairs/videos/${old}`);
    }

    const newImages = imageFiles.map((f) => f.filename);
    const newVideos = videoFiles.map((f) => f.filename);

    const nextImages = [...keepImages, ...newImages].slice(0, 6);
    const nextVideos = [...keepVideos, ...newVideos].slice(0, 2);

    const normalizedDeviceType = await this.resolveRepairDeviceType(
      dto.deviceType,
    );

    return this.prisma.repairRequest.update({
      where: { id: repairId },
      data: {
        deviceType: normalizedDeviceType,
        brand: dto.brand,
        model: dto.model,
        description: dto.description,
        images: nextImages,
        videos: nextVideos,
        // Re-submit after a rejection resets the status
        status: RepairRequestStatus.PENDING_REVIEW,
        rejectionReason: null,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  async listMine(
    userId: string,
    options: { page?: number; pageSize?: number } = {},
  ) {
    const page = Math.max(1, options.page ?? 1);
    const pageSize = Math.min(50, Math.max(1, options.pageSize ?? 20));
    const skip = (page - 1) * pageSize;

    const where = { userId };
    const [items, total] = await Promise.all([
      this.prisma.repairRequest.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          trackingCode: true,
          deviceType: true,
          brand: true,
          model: true,
          status: true,
          estimatedCost: true,
          createdAt: true,
          updatedAt: true,
          selectedDeliveryTime: true,
        },
      }),
      this.prisma.repairRequest.count({ where }),
    ]);

    return {
      items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    };
  }

  async detail(userId: string, repairId: string) {
    const repair = await this.prisma.repairRequest.findUnique({
      where: { id: repairId },
      include: {
        tickets: {
          select: {
            id: true,
            subject: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!repair) throw new NotFoundException('درخواست تعمیر یافت نشد');
    if (repair.userId !== userId) throw new ForbiddenException('عدم دسترسی');

    if (repair.status === RepairRequestStatus.SHIPPED_BACK) {
      await this.ensureReturnConfirmDeadline(repair.id);
      await this.tryAutoCompleteExpiredRepair(repair.id);
    }

    const fresh = await this.prisma.repairRequest.findUnique({
      where: { id: repairId },
      include: {
        tickets: {
          select: {
            id: true,
            subject: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!fresh) throw new NotFoundException('درخواست تعمیر یافت نشد');

    const paymentTx = await this.prisma.walletTransaction.findFirst({
      where: {
        referenceId: fresh.id,
        type: WalletTransactionType.SETTLEMENT,
        status: WalletTransactionStatus.SUCCESS,
        OR: [
          { meta: { path: ['kind'], equals: 'repair-payment' } },
          { meta: { path: ['repairId'], equals: fresh.id } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: {
        amount: true,
        createdAt: true,
        meta: true,
      },
    });

    const paymentMeta =
      paymentTx?.meta &&
      typeof paymentTx.meta === 'object' &&
      !Array.isArray(paymentTx.meta)
        ? (paymentTx.meta as Record<string, unknown>)
        : null;

    const userShippingNote = this.extractTaggedNote(
      fresh.adminNote,
      USER_SHIPPING_NOTE_MARK,
    );
    const adminReturnNote = this.extractTaggedNote(
      fresh.adminNote,
      ADMIN_RETURN_NOTE_MARK,
    );
    const inPersonPickupTime = this.extractTaggedNote(
      fresh.adminNote,
      ADMIN_RETURN_PICKUP_TIME_MARK,
    );
    const inPersonPickupSlotsRaw = this.extractTaggedNote(
      fresh.adminNote,
      ADMIN_RETURN_PICKUP_SLOTS_MARK,
    );
    const inPersonPickupSlots = (() => {
      if (!inPersonPickupSlotsRaw) return null;
      try {
        const parsed = JSON.parse(inPersonPickupSlotsRaw);
        if (!Array.isArray(parsed)) return null;
        return parsed.filter(
          (x): x is string => typeof x === 'string' && !!x.trim(),
        );
      } catch {
        return null;
      }
    })();
    const selectedPickupTime = this.extractTaggedNote(
      fresh.adminNote,
      USER_RETURN_PICKUP_TIME_MARK,
    );

    const courierEligibility = await this.shipmentCity.repairCourierEligibility(
      userId,
      fresh,
    );

    return {
      ...fresh,
      courierEligibility,
      adminNote: this.stripTaggedNotes(fresh.adminNote),
      userShippingNote,
      adminReturnNote,
      inPersonPickupTime,
      inPersonPickupSlots,
      selectedPickupTime,
      repairPayment: paymentTx
        ? {
            amount: Number(paymentTx.amount),
            paidAt: paymentTx.createdAt,
            paymentSource:
              paymentMeta?.paymentSource === 'GATEWAY' ? 'GATEWAY' : 'WALLET',
            refId: paymentMeta?.refId ? String(paymentMeta.refId) : null,
            authority: paymentMeta?.authority
              ? String(paymentMeta.authority)
              : null,
          }
        : null,
    };
  }

  // ---------------------------------------------------------------------------
  // User picks one of admin-provided slots
  // ---------------------------------------------------------------------------

  async selectSlot(userId: string, repairId: string, dto: SelectRepairSlotDto) {
    const repair = await this.ensureOwnership(userId, repairId);
    if (repair.status !== RepairRequestStatus.APPROVED) {
      throw new BadRequestException(
        'ابتدا باید درخواست شما توسط ادمین تایید شود',
      );
    }

    const selected = new Date(dto.selectedDeliveryTime);
    if (isNaN(selected.getTime()))
      throw new BadRequestException('زمان نامعتبر');

    // Validate that the selected datetime lies inside one of the advertised slots
    // (we compare against the start time only for simplicity, clients should send
    // the precise "from" date-time of the slot).
    const slots =
      (repair.availableSlots as Array<{
        date: string;
        from: string;
        to: string;
      }> | null) ?? [];
    const selectedMethod =
      dto.selectedDeliveryMethod === 'IN_PERSON' ? 'IN_PERSON' : 'SHIP';
    if (slots.length) {
      const within = slots.some((s) => {
        const fromIso = `${s.date}T${s.from}:00`;
        const toIso = `${s.date}T${s.to}:00`;
        const from = new Date(fromIso);
        const to = new Date(toIso);
        return selected >= from && selected <= to;
      });
      if (!within)
        throw new BadRequestException(
          'زمان انتخابی خارج از بازه‌های پیشنهادی است',
        );
    }

    const selectedIdx = slots.findIndex((s) => {
      const fromIso = `${s.date}T${s.from}:00`;
      return new Date(fromIso).getTime() === selected.getTime();
    });
    const pickedSlot = selectedIdx >= 0 ? (slots[selectedIdx] as any) : null;
    if (selectedMethod === 'IN_PERSON' && !pickedSlot?.allowInPersonPickup) {
      throw new BadRequestException('تحویل حضوری برای این بازه فعال نیست');
    }

    const updated = await this.prisma.repairRequest.update({
      where: { id: repairId },
      data: {
        selectedDeliveryTime: selected,
        status:
          selectedMethod === 'IN_PERSON'
            ? RepairRequestStatus.AWAITING_DELIVERY
            : RepairRequestStatus.DELIVERY_TIME_SELECTED,
        shippingTrackingCode:
          selectedMethod === 'IN_PERSON' ? 'IN_PERSON_PICKUP' : null,
      },
    });

    await this.notifyOwner(
      userId,
      updated.trackingCode,
      'زمان ارسال انتخاب شد',
      selectedMethod === 'IN_PERSON'
        ? 'زمان تحویل حضوری شما ثبت شد. لطفاً در زمان انتخابی، کالا را حضوری به مرکز طبقه تحویل دهید.'
        : 'زمان ارسال کالای شما ثبت شد. لطفاً در موعد مقرر کالا را ارسال کنید.',
      { repairId, status: updated.status, deliveryMethod: selectedMethod },
    );

    return updated;
  }

  // ---------------------------------------------------------------------------
  // User marks the device as shipped (tracking code + video mandatory)
  // ---------------------------------------------------------------------------

  async markShippedByUser(
    userId: string,
    repairId: string,
    dto: ShipRepairDto,
    video?: Express.Multer.File,
    photo?: Express.Multer.File,
  ) {
    const repair = await this.ensureOwnership(userId, repairId);

    if (repair.status !== RepairRequestStatus.DELIVERY_TIME_SELECTED) {
      throw new BadRequestException('ابتدا باید زمان ارسال را انتخاب کنید');
    }

    if (!video) {
      throw new BadRequestException('ویدیوی بسته‌بندی کالا الزامی است');
    }

    const shipmentMethod = resolveShipmentMethod(dto.shipmentMethod);
    let trackingCode: string | null = null;
    let courierName: string | null = null;
    let courierPhone: string | null = null;
    let shippingProvince: string | null = null;
    let shippingCity: string | null = null;
    if (shipmentMethod === 'POST') {
      trackingCode = assertPostalTracking(dto.trackingCode, false);
    } else {
      const courier = assertCourierFields(dto);
      courierName = courier.courierName;
      courierPhone = courier.courierPhone;
      const eligibility = await this.shipmentCity.repairCourierEligibility(
        userId,
        repair,
      );
      const origin =
        eligibility.originAddresses.find(
          (item) => item.id === dto.originAddressId,
        ) ??
        (eligibility.originAddresses.length === 1
          ? eligibility.originAddresses[0]
          : null);
      if (!origin) {
        throw new BadRequestException(
          'ارسال با پیک فقط وقتی استان و شهر مبدأ و هاب یکی باشد ممکن است',
        );
      }
      shippingProvince = origin.province;
      shippingCity = origin.city;
    }

    const updated = await this.prisma.repairRequest.update({
      where: { id: repairId },
      data: {
        shippingTrackingCode: trackingCode,
        shippingVideo: video.filename,
        shippingMethod: shipmentMethod,
        shippingCourierName: courierName,
        shippingCourierPhone: courierPhone,
        shippingCourierPhoto: photo?.filename ?? null,
        shippingProvince,
        shippingCity,
        adminNote: this.appendTaggedNote(
          repair.adminNote,
          USER_SHIPPING_NOTE_MARK,
          dto.note,
        ),
        status: RepairRequestStatus.AWAITING_DELIVERY,
      },
    });

    await this.notifyOwner(
      userId,
      updated.trackingCode,
      'کالا ارسال شد',
      'ارسال کالا به هاب طبقه ثبت شد. پس از دریافت توسط تیم ما به شما اطلاع داده می‌شود.',
      {
        repairId,
        status: updated.status,
        shippingTrackingCode: trackingCode,
      },
    );

    return updated;
  }

  // ---------------------------------------------------------------------------
  // User approves / rejects the inspection result (and its estimated cost)
  // ---------------------------------------------------------------------------

  async respondToResult(
    userId: string,
    repairId: string,
    dto: ConfirmRepairResultDto,
  ) {
    const repair = await this.ensureOwnership(userId, repairId);
    if (repair.status !== RepairRequestStatus.RESULT_READY) {
      throw new BadRequestException('هنوز نتیجه کارشناسی اعلام نشده است');
    }

    if (dto.decision === 'REJECT') {
      const reason = (dto.note ?? '').trim();
      if (reason.length < 3) {
        throw new BadRequestException('برای رد هزینه، نوشتن دلیل الزامی است');
      }
      const addresses = await this.prisma.address.findMany({
        where: { userId },
        select: { id: true, fullAddress: true, postalCode: true },
      });
      let returnAddress = '';
      const manual = (dto.returnAddressText ?? '').trim();
      if (addresses.length) {
        if (dto.returnAddressId) {
          const selected = addresses.find((x) => x.id === dto.returnAddressId);
          if (!selected) {
            throw new BadRequestException('آدرس انتخابی معتبر نیست');
          }
          returnAddress = selected.fullAddress;
        } else if (manual.length >= 10) {
          // Allow manual return address even when user has saved addresses.
          returnAddress = manual;
        } else {
          throw new BadRequestException(
            'لطفاً یک آدرس برای بازگشت کالا انتخاب کنید',
          );
        }
      } else {
        if (manual.length < 10) {
          throw new BadRequestException('آدرس بازگشت کالا الزامی است');
        }
        returnAddress = manual;
      }

      const readyForReturn = await this.prisma.repairRequest.update({
        where: { id: repairId },
        data: {
          status: RepairRequestStatus.READY_TO_SHIP,
          userCostApproved: false,
          rejectionReason: `عدم موافقت با هزینه: ${reason}\nآدرس برگشت: ${returnAddress}`,
        },
      });
      await this.notifyOwner(
        userId,
        readyForReturn.trackingCode,
        'عدم تایید هزینه ثبت شد',
        'عدم موافقت شما با هزینه کارشناسی ثبت شد. تیم پشتیبانی روش برگشت کالا را ثبت و به شما اعلام می‌کند.',
        { repairId, status: readyForReturn.status },
      );
      return readyForReturn;
    }

    const estimated = Number(repair.estimatedCost ?? 0);
    const approved = await this.prisma.repairRequest.update({
      where: { id: repairId },
      data: {
        userCostApproved: true,
        status:
          estimated > 0
            ? RepairRequestStatus.RESULT_READY
            : RepairRequestStatus.IN_PROGRESS,
      },
    });
    await this.notifyOwner(
      userId,
      approved.trackingCode,
      estimated > 0 ? 'تایید هزینه ثبت شد' : 'تعمیر کالای شما آغاز شد',
      estimated > 0
        ? 'تایید شما ثبت شد. لطفاً پرداخت را تکمیل کنید تا عملیات تعمیر شروع شود.'
        : 'تایید هزینه کارشناسی ثبت شد. عملیات تعمیر در حال انجام است.',
      { repairId, status: approved.status },
    );
    return approved;
  }

  async payForRepair(userId: string, repairId: string, dto: RepairPayDto) {
    const repair = await this.ensureOwnership(userId, repairId);
    if (
      repair.status !== RepairRequestStatus.RESULT_READY ||
      !repair.userCostApproved
    ) {
      throw new BadRequestException('ابتدا باید نتیجه کارشناسی را تایید کنید');
    }
    const amount = Number(repair.estimatedCost ?? 0);
    if (amount <= 0) {
      return this.prisma.repairRequest.update({
        where: { id: repairId },
        data: { status: RepairRequestStatus.IN_PROGRESS },
      });
    }

    if (dto.paymentMethod === 'WALLET') {
      const wallet = await this.prisma.wallet.findUnique({ where: { userId } });
      if (!wallet || Number(wallet.balanceAvailable) < amount) {
        throw new BadRequestException('موجودی کیف پول کافی نیست');
      }
      await this.prisma.$transaction([
        this.prisma.wallet.update({
          where: { userId },
          data: { balanceAvailable: { decrement: amount } },
        }),
        this.prisma.walletTransaction.create({
          data: {
            walletId: wallet.id,
            type: WalletTransactionType.SETTLEMENT,
            status: WalletTransactionStatus.SUCCESS,
            amount,
            referenceId: repairId,
            meta: {
              kind: 'repair-payment',
              repairId,
              repairTrackingCode: repair.trackingCode,
              paymentSource: 'WALLET',
              description: 'پرداخت هزینه تعمیرات',
            },
          },
        }),
        this.prisma.repairRequest.update({
          where: { id: repairId },
          data: { status: RepairRequestStatus.IN_PROGRESS },
        }),
      ]);
      return { paid: true, method: 'WALLET', paymentUrl: null };
    }

    const initiated = await this.paymentsService.initiateRepairPayment(
      repairId,
      userId,
    );
    return {
      paid: true,
      method: 'GATEWAY',
      paymentUrl: initiated.paymentUrl,
      message:
        'لینک پرداخت صادر شد. شروع تعمیر بعد از پرداخت موفق انجام می‌شود.',
    };
  }

  // ---------------------------------------------------------------------------
  // User confirms receipt of the returned device
  // ---------------------------------------------------------------------------

  async confirmReturnDelivery(
    userId: string,
    repairId: string,
    dto?: ConfirmReturnDeliveryDto,
  ) {
    const repair = await this.ensureOwnership(userId, repairId);
    if (repair.status !== RepairRequestStatus.SHIPPED_BACK) {
      throw new BadRequestException('کالا هنوز برای شما ارسال نشده است');
    }

    let nextAdminNote = repair.adminNote;
    if (repair.returnTrackingCode === 'IN_PERSON_PICKUP') {
      const selected = (dto?.selectedPickupTime ?? '').trim();
      const slotsRaw = this.extractTaggedNote(
        repair.adminNote,
        ADMIN_RETURN_PICKUP_SLOTS_MARK,
      );
      if (slotsRaw) {
        let slots: string[] = [];
        try {
          const parsed = JSON.parse(slotsRaw);
          if (Array.isArray(parsed)) {
            slots = parsed.filter((x): x is string => typeof x === 'string');
          }
        } catch {
          slots = [];
        }
        if (!selected) {
          throw new BadRequestException(
            'لطفاً زمان تحویل حضوری را انتخاب کنید',
          );
        }
        if (slots.length && !slots.includes(selected)) {
          throw new BadRequestException('زمان انتخابی معتبر نیست');
        }
      } else if (!selected) {
        throw new BadRequestException('لطفاً زمان تحویل حضوری را انتخاب کنید');
      }
      nextAdminNote = this.appendTaggedNote(
        nextAdminNote,
        USER_RETURN_PICKUP_TIME_MARK,
        selected,
      );
    }

    const updated = await this.prisma.repairRequest.update({
      where: { id: repairId },
      data: {
        status: RepairRequestStatus.COMPLETED,
        adminNote: nextAdminNote,
      },
    });

    await this.notifyOwner(
      userId,
      updated.trackingCode,
      'فرایند تعمیر کامل شد',
      'دریافت کالا ثبت شد. فرایند تعمیر شما با موفقیت خاتمه یافت.',
      { repairId, status: updated.status },
    );
    return updated;
  }

  // ---------------------------------------------------------------------------
  // User cancels a not-yet-shipped request
  // ---------------------------------------------------------------------------

  async cancelByUser(userId: string, repairId: string, reason?: string) {
    const repair = await this.ensureOwnership(userId, repairId);
    const cancellable: RepairRequestStatus[] = [
      RepairRequestStatus.PENDING_REVIEW,
      RepairRequestStatus.APPROVED,
      RepairRequestStatus.DELIVERY_TIME_SELECTED,
    ];
    const isInPersonAwaiting =
      repair.status === RepairRequestStatus.AWAITING_DELIVERY &&
      repair.shippingTrackingCode === 'IN_PERSON_PICKUP';

    if (!cancellable.includes(repair.status) && !isInPersonAwaiting) {
      throw new BadRequestException('در این وضعیت لغو درخواست ممکن نیست');
    }

    const updated = await this.prisma.repairRequest.update({
      where: { id: repairId },
      data: {
        status: RepairRequestStatus.CANCELLED,
        rejectionReason: reason ?? 'لغو توسط کاربر',
      },
    });
    await this.notifyOwner(
      userId,
      updated.trackingCode,
      'درخواست تعمیر لغو شد',
      'لغو درخواست توسط شما ثبت شد. اگر کالا را ارسال کرده‌اید، سریعاً با پشتیبانی تماس بگیرید.',
      { repairId, status: updated.status },
    );
    return updated;
  }

  // ---------------------------------------------------------------------------
  // Auto-complete shipped-back repairs if owner doesn't confirm in time
  // ---------------------------------------------------------------------------
  private async getReturnConfirmDeadlineMinutes(): Promise<number> {
    const keys = [
      'REPAIR_RETURN_CONFIRM_DEADLINE_MINUTES',
      'REPAIR_AUTO_COMPLETE_DAYS_AFTER_SHIP_BACK',
    ] as const;
    const rows = await this.prisma.systemSetting.findMany({
      where: { key: { in: [...keys] } },
      select: { key: true, value: true },
    });
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const minutesRaw = map.REPAIR_RETURN_CONFIRM_DEADLINE_MINUTES?.trim();
    if (minutesRaw) {
      const parsed = Number(minutesRaw.replace(/[^\d]/g, ''));
      if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    }
    const days = Number(map.REPAIR_AUTO_COMPLETE_DAYS_AFTER_SHIP_BACK ?? 3);
    const safeDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 3;
    return safeDays * 24 * 60;
  }

  private async getRepairAutoCompleteDaysAfterShipBack(): Promise<number> {
    const minutes = await this.getReturnConfirmDeadlineMinutes();
    return Math.max(1, Math.ceil(minutes / (24 * 60)));
  }

  async ensureReturnConfirmDeadline(repairId: string): Promise<void> {
    const repair = await this.prisma.repairRequest.findUnique({
      where: { id: repairId },
      select: {
        id: true,
        status: true,
        returnConfirmDeadline: true,
        updatedAt: true,
        createdAt: true,
      },
    });
    if (!repair) return;
    if (repair.returnConfirmDeadline) return;
    if (repair.status !== RepairRequestStatus.SHIPPED_BACK) return;

    const minutes = await this.getReturnConfirmDeadlineMinutes();
    const base = repair.updatedAt ?? repair.createdAt ?? new Date();
    const ageMs = Date.now() - base.getTime();
    const deadlineBase = ageMs > minutes * 60 * 1000 ? new Date() : base;
    const returnConfirmDeadline = new Date(
      deadlineBase.getTime() + minutes * 60 * 1000,
    );
    await this.prisma.repairRequest.update({
      where: { id: repairId },
      data: { returnConfirmDeadline },
    });
  }

  async tryAutoCompleteExpiredRepair(repairId: string): Promise<boolean> {
    const repair = await this.prisma.repairRequest.findUnique({
      where: { id: repairId },
    });
    if (!repair || repair.status !== RepairRequestStatus.SHIPPED_BACK) {
      return false;
    }

    let expired = false;
    if (repair.returnConfirmDeadline) {
      expired = repair.returnConfirmDeadline.getTime() <= Date.now();
    } else {
      const minutes = await this.getReturnConfirmDeadlineMinutes();
      const base = repair.updatedAt ?? repair.createdAt ?? new Date();
      expired = Date.now() - base.getTime() >= minutes * 60 * 1000;
    }
    if (!expired) return false;

    const updated = await this.prisma.repairRequest.updateMany({
      where: {
        id: repairId,
        status: RepairRequestStatus.SHIPPED_BACK,
      },
      data: { status: RepairRequestStatus.COMPLETED },
    });
    if (!updated.count) return false;

    await this.notifyOwner(
      repair.userId,
      repair.trackingCode,
      'فرایند تعمیر تکمیل شد',
      'به‌دلیل عدم تایید دریافت در مهلت مقرر، فرایند تعمیر به‌صورت خودکار تکمیل شد.',
      { repairId, status: RepairRequestStatus.COMPLETED },
    );
    return true;
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async autoCompleteReturnedRepairs(): Promise<void> {
    const now = new Date();
    const legacyDays = await this.getRepairAutoCompleteDaysAfterShipBack();
    const legacyCutoff = new Date(
      Date.now() - legacyDays * 24 * 60 * 60 * 1000,
    );
    const candidates = await this.prisma.repairRequest.findMany({
      where: {
        status: RepairRequestStatus.SHIPPED_BACK,
        OR: [
          { returnConfirmDeadline: { lte: now } },
          {
            returnConfirmDeadline: null,
            updatedAt: { lte: legacyCutoff },
          },
        ],
      },
      select: {
        id: true,
        userId: true,
        trackingCode: true,
      },
      take: 200,
      orderBy: { updatedAt: 'asc' },
    });

    for (const row of candidates) {
      await this.tryAutoCompleteExpiredRepair(row.id);
    }
  }
}

// re-export for other modules that may rely on the old filename
export type RepairServicePublic = Prisma.RepairRequestGetPayload<object>;
