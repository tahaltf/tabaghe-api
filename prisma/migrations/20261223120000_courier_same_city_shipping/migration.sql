-- CreateEnum
CREATE TYPE "ShipmentMethod" AS ENUM ('POST', 'COURIER');

-- AlterTable Order
ALTER TABLE "Order" ADD COLUMN "shippingProvince" TEXT;
ALTER TABLE "Order" ADD COLUMN "shippingCity" TEXT;
ALTER TABLE "Order" ADD COLUMN "shipmentMethod" "ShipmentMethod";
ALTER TABLE "Order" ADD COLUMN "courierName" TEXT;
ALTER TABLE "Order" ADD COLUMN "courierPhone" TEXT;
ALTER TABLE "Order" ADD COLUMN "courierPhoto" TEXT;
ALTER TABLE "Order" ADD COLUMN "courierOriginAddressId" TEXT;
ALTER TABLE "Order" ADD COLUMN "sellerShippingProvince" TEXT;
ALTER TABLE "Order" ADD COLUMN "sellerShippingCity" TEXT;
ALTER TABLE "Order" ADD COLUMN "buyerShipmentMethod" "ShipmentMethod";
ALTER TABLE "Order" ADD COLUMN "buyerCourierName" TEXT;
ALTER TABLE "Order" ADD COLUMN "buyerCourierPhone" TEXT;
ALTER TABLE "Order" ADD COLUMN "buyerCourierPhoto" TEXT;
ALTER TABLE "Order" ADD COLUMN "platformProvince" TEXT;
ALTER TABLE "Order" ADD COLUMN "platformCity" TEXT;
ALTER TABLE "Order" ADD COLUMN "hubToBuyerShipmentMethod" "ShipmentMethod";
ALTER TABLE "Order" ADD COLUMN "hubToBuyerCourierName" TEXT;
ALTER TABLE "Order" ADD COLUMN "hubToBuyerCourierPhone" TEXT;
ALTER TABLE "Order" ADD COLUMN "hubToBuyerCourierPhoto" TEXT;
ALTER TABLE "Order" ADD COLUMN "hubToSellerShipmentMethod" "ShipmentMethod";
ALTER TABLE "Order" ADD COLUMN "hubToSellerCourierName" TEXT;
ALTER TABLE "Order" ADD COLUMN "hubToSellerCourierPhone" TEXT;
ALTER TABLE "Order" ADD COLUMN "hubToSellerCourierPhoto" TEXT;
ALTER TABLE "Order" ADD COLUMN "returnShipmentMethod" "ShipmentMethod";
ALTER TABLE "Order" ADD COLUMN "returnCourierName" TEXT;
ALTER TABLE "Order" ADD COLUMN "returnCourierPhone" TEXT;
ALTER TABLE "Order" ADD COLUMN "returnCourierPhoto" TEXT;

-- AlterTable RepairRequest
ALTER TABLE "RepairRequest" ADD COLUMN "shippingProvince" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "shippingCity" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "shippingMethod" "ShipmentMethod";
ALTER TABLE "RepairRequest" ADD COLUMN "shippingCourierName" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "shippingCourierPhone" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "shippingCourierPhoto" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "returnShipmentMethod" "ShipmentMethod";
ALTER TABLE "RepairRequest" ADD COLUMN "returnCourierName" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "returnCourierPhone" TEXT;
ALTER TABLE "RepairRequest" ADD COLUMN "returnCourierPhoto" TEXT;
