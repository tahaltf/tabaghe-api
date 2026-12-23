export type ShipmentMethodValue = 'POST' | 'COURIER' | null | undefined;

export function hasShipmentProof(input: {
  trackingCode?: string | null;
  shipmentMethod?: ShipmentMethodValue;
  courierName?: string | null;
}): boolean {
  if (input.shipmentMethod === 'COURIER') {
    return Boolean(String(input.courierName ?? '').trim());
  }
  return Boolean(String(input.trackingCode ?? '').trim());
}

export function shipmentProofCode(input: {
  trackingCode?: string | null;
  shipmentMethod?: ShipmentMethodValue;
  courierName?: string | null;
}): string | null {
  if (!hasShipmentProof(input)) return null;
  if (input.shipmentMethod === 'COURIER') return 'COURIER';
  return String(input.trackingCode ?? '').trim() || null;
}

export function courierSummary(input: {
  courierName?: string | null;
  courierPhone?: string | null;
}): string {
  const name = String(input.courierName ?? '').trim();
  const phone = String(input.courierPhone ?? '').trim();
  if (name && phone) return `پیک ${name} با شماره ${phone}`;
  if (name) return `پیک ${name}`;
  return 'پیک';
}
