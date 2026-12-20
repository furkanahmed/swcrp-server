import {
  STRIPE_CURRENCY,
  STRIPE_MAX_AMOUNT_CENTS,
  STRIPE_MIN_AMOUNT_CENTS,
} from "../config/stripe";

// Small pure helpers shared by the payment routes, Stripe webhook and tests.

export interface CheckoutSessionLike {
  id?: string;
  status?: string | null;
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  payment_intent?: string | { id?: string } | null;
  payment_method_types?: string[] | null;
  metadata?: Record<string, string> | null;
}

export interface PaymentMatchInput {
  sessionId: string;
  amount: number;
  requestId?: string;
  customerId?: string;
}

export function toStripeAmount(amount: number): number {
  return Math.round(amount * 100);
}

export function getStripeAmountError(amount: number): string | null {
  if (!Number.isFinite(amount) || amount <= 0) {
    return "The final fee is not ready for payment.";
  }

  const cents = toStripeAmount(amount);
  if (cents < STRIPE_MIN_AMOUNT_CENTS) {
    return `Stripe requires a minimum payment of $${(STRIPE_MIN_AMOUNT_CENTS / 100).toFixed(2)} USD.`;
  }
  if (cents > STRIPE_MAX_AMOUNT_CENTS) {
    return `Payment amount cannot exceed $${(STRIPE_MAX_AMOUNT_CENTS / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} USD.`;
  }

  return null;
}

// A Checkout Session is only paid when Stripe says it is complete AND paid.
// An open or completed-but-unpaid session must never mark a request as PAID.
export function isPaidCheckoutSession(session: CheckoutSessionLike): boolean {
  return session.status === "complete" && session.payment_status === "paid";
}

export function getStripeTransactionId(session: CheckoutSessionLike): string {
  const paymentIntent = session.payment_intent;
  if (typeof paymentIntent === "string" && paymentIntent.trim()) {
    return paymentIntent;
  }
  if (
    paymentIntent &&
    typeof paymentIntent === "object" &&
    typeof paymentIntent.id === "string" &&
    paymentIntent.id.trim()
  ) {
    return paymentIntent.id;
  }
  return typeof session.id === "string" ? session.id : "";
}

export function getStripePaymentMethod(session: CheckoutSessionLike): string {
  const methods = Array.isArray(session.payment_method_types)
    ? session.payment_method_types.filter(
        (method): method is string => typeof method === "string" && method.trim().length > 0
      )
    : [];
  return methods.length > 0 ? methods.join(", ") : "stripe";
}

export function doesStripeSessionMatchPayment(
  session: CheckoutSessionLike,
  payment: PaymentMatchInput
): boolean {
  if (session.id !== payment.sessionId) return false;
  if (session.currency?.toLowerCase() !== STRIPE_CURRENCY) return false;
  if (session.amount_total !== toStripeAmount(payment.amount)) return false;
  if (payment.requestId && session.metadata?.requestId !== payment.requestId) return false;
  if (payment.customerId && session.metadata?.customerId !== payment.customerId) return false;
  return true;
}
