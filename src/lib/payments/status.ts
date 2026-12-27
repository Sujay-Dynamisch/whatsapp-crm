// ============================================================
// One rule for a lead's status in Payments (page, counts and export):
//   paid     money recorded (or the paid tag)
//   receipt  sent a payment receipt on WhatsApp that nobody has recorded
//            yet — the caller checks the money arrived, then records it
//   closed   not proceeding (closing after the receipt settles the receipt)
//   pending  got the payment link, nothing else
// ============================================================

export type PaymentStatus = 'pending' | 'receipt' | 'paid' | 'closed';

export function paymentStatus(l: { paid: boolean; receiptAt: string | null; closedAt: string | null }): PaymentStatus {
  if (l.paid) return 'paid';
  if (l.receiptAt && !(l.closedAt && Date.parse(l.closedAt) >= Date.parse(l.receiptAt))) return 'receipt';
  return l.closedAt ? 'closed' : 'pending';
}
