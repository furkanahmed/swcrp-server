import Stripe from "stripe";

// Stripe supports USD as a two-decimal currency. The platform stores fees as
// USD amounts and converts them to cents only when talking to Stripe.
export const STRIPE_CURRENCY = "usd";
export const STRIPE_MIN_AMOUNT_CENTS = 50;
export const STRIPE_MAX_AMOUNT_CENTS = 99_999_999;

export class StripeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StripeConfigError";
  }
}

let stripeClient: Stripe | null = null;
let cachedSecretKey = "";

export function getStripe(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new StripeConfigError("STRIPE_SECRET_KEY is not set.");
  }

  // Reuse one client, but recreate it if the configured test key changes.
  if (!stripeClient || cachedSecretKey !== secretKey) {
    stripeClient = new Stripe(secretKey);
    cachedSecretKey = secretKey;
  }

  return stripeClient;
}

export function getStripeWebhookSecret(): string {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    throw new StripeConfigError("STRIPE_WEBHOOK_SECRET is not set.");
  }
  return webhookSecret;
}
