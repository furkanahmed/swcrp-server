const assert = require("node:assert/strict");
const { test } = require("node:test");
const Stripe = require("stripe");
const { paymentWebhookHandler } = require("../routes/paymentRoutes");
const {
  doesStripeSessionMatchPayment,
  getStripeAmountError,
  getStripePaymentMethod,
  getStripeTransactionId,
  isPaidCheckoutSession,
  toStripeAmount,
} = require("./payment");

test("converts USD fees to integer cents", () => {
  assert.equal(toStripeAmount(12.5), 1250);
  assert.equal(toStripeAmount(0.1 + 0.2), 30);
  assert.equal(toStripeAmount(19.999), 2000);
});

test("enforces Stripe USD minimum and maximum amounts", () => {
  assert.equal(getStripeAmountError(0.5), null);
  assert.match(getStripeAmountError(0.49), /minimum/i);
  assert.match(getStripeAmountError(0), /not ready/i);
  assert.match(getStripeAmountError(-1), /not ready/i);
  assert.match(getStripeAmountError(Number.NaN), /not ready/i);
  assert.equal(getStripeAmountError(999999.99), null);
  assert.match(getStripeAmountError(1000000), /exceed/i);
});

test("only complete and paid sessions count as paid", () => {
  assert.equal(
    isPaidCheckoutSession({ status: "complete", payment_status: "paid" }),
    true
  );
  assert.equal(
    isPaidCheckoutSession({ status: "complete", payment_status: "unpaid" }),
    false
  );
  assert.equal(
    isPaidCheckoutSession({ status: "open", payment_status: "paid" }),
    false
  );
  assert.equal(isPaidCheckoutSession({ status: "expired", payment_status: null }), false);
});

test("uses the PaymentIntent id as the transaction id and falls back to session id", () => {
  assert.equal(
    getStripeTransactionId({ id: "cs_test_1", payment_intent: "pi_123" }),
    "pi_123"
  );
  assert.equal(
    getStripeTransactionId({ id: "cs_test_1", payment_intent: { id: "pi_456" } }),
    "pi_456"
  );
  assert.equal(getStripeTransactionId({ id: "cs_test_1", payment_intent: null }), "cs_test_1");
});

test("builds a readable payment method label", () => {
  assert.equal(getStripePaymentMethod({ payment_method_types: ["card"] }), "card");
  assert.equal(
    getStripePaymentMethod({ payment_method_types: ["card", "link"] }),
    "card, link"
  );
  assert.equal(getStripePaymentMethod({ payment_method_types: null }), "stripe");
});

test("matches a Stripe session to the saved payment amount, currency and metadata", () => {
  const session = {
    id: "cs_test_123",
    currency: "usd",
    amount_total: 1250,
    metadata: { requestId: "request-1", customerId: "customer-1" },
  };
  const payment = {
    sessionId: "cs_test_123",
    amount: 12.5,
    requestId: "request-1",
    customerId: "customer-1",
  };

  assert.equal(doesStripeSessionMatchPayment(session, payment), true);
  assert.equal(doesStripeSessionMatchPayment({ ...session, amount_total: 1200 }, payment), false);
  assert.equal(doesStripeSessionMatchPayment({ ...session, currency: "bdt" }, payment), false);
  assert.equal(
    doesStripeSessionMatchPayment(
      { ...session, metadata: { ...session.metadata, requestId: "request-2" } },
      payment
    ),
    false
  );
  assert.equal(
    doesStripeSessionMatchPayment(
      { ...session, metadata: { ...session.metadata, customerId: "customer-2" } },
      payment
    ),
    false
  );
  assert.equal(
    doesStripeSessionMatchPayment({ ...session, id: "cs_test_other" }, payment),
    false
  );
});

function createWebhookResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function createWebhookRequest(body, signature) {
  return {
    body,
    header(name) {
      return name.toLowerCase() === "stripe-signature" ? signature : undefined;
    },
  };
}

test("webhook rejects requests without a Stripe signature or raw body", async () => {
  const response = createWebhookResponse();
  await paymentWebhookHandler(createWebhookRequest(Buffer.from("{}"), undefined), response);

  assert.equal(response.statusCode, 400);
  assert.equal(response.body.success, false);

  const invalidResponse = createWebhookResponse();
  await paymentWebhookHandler({ body: {}, header: () => "t=1,v1=bad" }, invalidResponse);
  assert.equal(invalidResponse.statusCode, 400);
});

test("webhook verifies the raw signed payload and ignores unrelated events", async () => {
  const previousSecretKey = process.env.STRIPE_SECRET_KEY;
  const previousWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_SECRET_KEY = "sk_test_webhook_unit";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_webhook_unit";

  try {
    const payload = JSON.stringify({
      id: "evt_test_unrelated",
      object: "event",
      type: "payment_intent.created",
      data: { object: {} },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET,
    });
    const response = createWebhookResponse();

    await paymentWebhookHandler(
      createWebhookRequest(Buffer.from(payload), signature),
      response
    );

    assert.equal(response.statusCode, null);
    assert.deepEqual(response.body, { received: true });

    const badSignatureResponse = createWebhookResponse();
    await paymentWebhookHandler(
      createWebhookRequest(Buffer.from(payload), Stripe.webhooks.generateTestHeaderString({
        payload,
        secret: "whsec_wrong",
      })),
      badSignatureResponse
    );
    assert.equal(badSignatureResponse.statusCode, 400);
  } finally {
    if (previousSecretKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousSecretKey;
    if (previousWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
  }
});
