import { BadRequestException } from '@nestjs/common';
import { existsSync, mkdirSync } from 'fs';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { randomUUID } from 'crypto';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import {
  ORDER_SHIPPING_VIDEO_MAX_BYTES,
  ORDER_VIDEO_UPLOAD_DIR,
} from './order-shipping-video-upload.config';

export const COURIER_PHOTO_UPLOAD_DIR = './uploads/courier-photos';
export const COURIER_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

const VIDEO_MIME =
  /\/(mp4|mov|quicktime|x-msvideo|mpeg|webm|3gpp|3gp|x-matroska)$/;
const IMAGE_MIME = /\/(jpg|jpeg|png|webp)$/;

const ensureDir = (path: string) => {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
};

export const orderShipmentMulterOptions: MulterOptions = {
  storage: diskStorage({
    destination: (_req, file, cb) => {
      const dir =
        file.fieldname === 'photo'
          ? COURIER_PHOTO_UPLOAD_DIR
          : ORDER_VIDEO_UPLOAD_DIR;
      ensureDir(dir);
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const prefix = file.fieldname === 'photo' ? 'courier' : 'video';
      cb(null, `${prefix}-${randomUUID()}${extname(file.originalname)}`);
    },
  }),
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'photo') {
      if (!IMAGE_MIME.test(file.mimetype)) {
        return cb(
          new BadRequestException(
            'فقط فایل‌های تصویری jpg، png یا webp مجازند؛ حداکثر حجم ۵ مگابایت.',
          ),
          false,
        );
      }
      cb(null, true);
      return;
    }
    if (!VIDEO_MIME.test(file.mimetype)) {
      return cb(
        new BadRequestException(
          'فقط فایل‌های ویدیویی مجازند؛ حداکثر حجم ۲۰ مگابایت.',
        ),
        false,
      );
    }
    cb(null, true);
  },
  limits: { fileSize: ORDER_SHIPPING_VIDEO_MAX_BYTES },
};

export const courierPhotoOnlyMulterOptions: MulterOptions = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      ensureDir(COURIER_PHOTO_UPLOAD_DIR);
      cb(null, COURIER_PHOTO_UPLOAD_DIR);
    },
    filename: (_req, file, cb) => {
      cb(null, `courier-${randomUUID()}${extname(file.originalname)}`);
    },
  }),
  fileFilter: (_req, file, cb) => {
    if (!IMAGE_MIME.test(file.mimetype)) {
      return cb(
        new BadRequestException(
          'فقط فایل‌های تصویری jpg، png یا webp مجازند؛ حداکثر حجم ۵ مگابایت.',
        ),
        false,
      );
    }
    cb(null, true);
  },
  limits: { fileSize: COURIER_PHOTO_MAX_BYTES },
};
