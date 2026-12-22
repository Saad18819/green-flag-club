// Thin wrapper over the official Razorpay SDK. Every call has a hard timeout so a hung provider cannot hang a function.
import Razorpay from 'razorpay';

const withTimeout = (p, ms = 7000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('provider_timeout')), ms))]);

export function razorpayProvider({ keyId, keySecret }) {
  const rz = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return {
    createOrder: (o) => withTimeout(rz.orders.create(o)),
    async findOrderByReceipt(receipt) { const r = await withTimeout(rz.orders.all({ receipt, count: 5 })); return r.items?.find((x) => x.receipt === receipt) ?? null; },
    fetchPayment: (id) => withTimeout(rz.payments.fetch(id)),
    fetchOrderPayments: async (orderId) => (await withTimeout(rz.orders.fetchPayments(orderId))).items ?? [],
    async listPayments({ from, to, count = 100, skip = 0 }) { return (await withTimeout(rz.payments.all({ from, to, count, skip }))).items ?? []; },
    createRefund: (paymentId, p) => withTimeout(rz.payments.refund(paymentId, p)),
    async findRefundByKey(paymentId, key) { const r = await withTimeout(rz.payments.fetchMultipleRefund(paymentId, { count: 100 })); return r.items?.find((x) => x.notes?.refund_key === key) ?? null; },
  };
}
