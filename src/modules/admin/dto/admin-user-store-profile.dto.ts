import { IsBoolean } from 'class-validator';

export class AdminSetUserStoreProfileDto {
  @IsBoolean({ message: 'مقدار نمایش اطلاعات فروشگاه باید true/false باشد' })
  storeProfileEnabled!: boolean;
}
