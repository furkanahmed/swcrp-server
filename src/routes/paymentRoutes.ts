import { Router, type Request, type Response } from "express";
import mongoose, { type Types } from "mongoose";
import type Stripe from "stripe";
import {
  PAYMENT_STATUS,
  REQUEST_STATUS,
  ROLES,
} from "../constants";
import {
  getStripe,
  getStripeWebhookSecret,
  STRIPE_CURRENCY,
  StripeConfigError,
} from "../config/stripe";
import { requireAuth, type AuthContext } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { CollectionRequest } from "../models/CollectionRequest";
import { Payment } from "../models/Payment";
import {
  fulfillPaidCheckoutSession,
  markPaymentFailed,
  paymentTransactionReference,
} from "../services/paymentService";
import { getPagination, getTotalPages } from "../utils/pagination";
import {
  doesStripeSessionMatchPayment,
  getStripeAmountError,
  isPaidCheckoutSession,
  toStripeAmount,
} from "../utils/payment";

interface PaymentLike {
  _id: unknown;
  request: unknown;
  customer: unknown;
  sessionId: string;
  transactionId?: string;
  amount: number;
  method: string;
  status: string;
  failureReason?: string;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface PopulatedRequest {
  _id?: unknown;
  requestNumber?: string;
  status?: string;
  finalFee?: number;
}

function serializePayment(payment: PaymentLike) {
  const populated =
    payment.request &&
    typeof payment.request === "object" &&
    "requestNumber" in payment.request
      ? (payment.request as PopulatedRequest)
      : null;
  const requestId = populated ? populated._id : payment.request;

  return {
    _id: String(payment._id),
    request: {
      _id: String(requestId ?? ""),
      requestNumber: populated?.requestNumber ?? "",
      status: populated?.status ?? "",
      finalFee: populated?.finalFee ?? null,
    },
    requestNumber: populated?.requestNumber ?? "",
    sessionId: payment.sessionId,
    transactionId: paymentTransactionReference(payment),
    amount: payment.amount,
    currency: STRIPE_CURRENCY.toUpperCase(),
    method: payment.method,
    status: payment.status,
    failureReason: payment.failureReason ?? "",
    date: payment.paidAt ?? payment.createdAt,
    paidAt: payment.paidAt ?? null,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

function getBody(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === "object"
    ? (req.body as Record<string, unknown>)
    : {};
}

function isStripeResourceMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "resource_missing"
  );
}

function sendConfigError(res: Response, error: StripeConfigError): void {
  console.error("Stripe configuration error:", error.message);
  res.status(503).json({
    success: false,
    message: "Online payment is not configured on the server yet.",
  });
}

async function retrieveCheckoutSession(
  stripe: Stripe,
  sessionId: string
): Promise<Stripe.Checkout.Session | null> {
  try {
    return await stripe.checkout.sessions.retrieve(sessionId);
  } catch (error) {
    if (isStripeResourceMissing(error)) return null;
    throw error;
  }
}

async function expireCheckoutSession(stripe: Stripe, sessionId: string): Promise<void> {
  try {
    await stripe.checkout.sessions.expire(sessionId);
  } catch (error) {
    // The session may already be expired or completed by a concurrent request.
    if (!isStripeResourceMissing(error)) {
      console.error("Could not expire Stripe Checkout Session:", error);
    }
  }
}

function getFrontendBaseUrl(): string {
  return (process.env.FRONTEND_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

function findOwnedPayment(sessionId: string, customerId: Types.ObjectId) {
  return Payment.findOne({ sessionId, customer: customerId });
}

export const paymentRoutes = Router();
paymentRoutes.use(requireAuth, requireRole(ROLES.CUSTOMER));

// Creates (or safely reuses) a Stripe Checkout Session for a request whose
// final fee is ready. The amount always comes from the saved finalFee.
paymentRoutes.post("/checkout", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const body = getBody(req);
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";

  if (!mongoose.isValidObjectId(requestId)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: requestId,
    customer: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Request not found." });
    return;
  }
  if (request.status === REQUEST_STATUS.PAID) {
    res.status(409).json({ success: false, message: "This request has already been paid." });
    return;
  }
  if (request.status !== REQUEST_STATUS.AWAITING_PAYMENT) {
    res.status(409).json({
      success: false,
      message: "Payment is available only when the request is awaiting payment.",
    });
    return;
  }

  const amountError = getStripeAmountError(request.finalFee ?? Number.NaN);
  if (amountError || typeof request.finalFee !== "number") {
    res.status(409).json({
      success: false,
      message: amountError ?? "The final fee is not ready for payment.",
    });
    return;
  }
  const finalFee = request.finalFee;

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (error) {
    if (error instanceof StripeConfigError) {
      sendConfigError(res, error);
      return;
    }
    throw error;
  }

  try {
    const pendingPayments = await Payment.find({
      request: request._id,
      customer: auth.user._id,
      status: PAYMENT_STATUS.PENDING,
    }).sort({ createdAt: -1 });

    for (const pending of pendingPayments) {
      const existing = await retrieveCheckoutSession(stripe, pending.sessionId);

      if (
        existing &&
        existing.status === "open" &&
        existing.url &&
        pending.amount === finalFee &&
        doesStripeSessionMatchPayment(existing, {
          sessionId: pending.sessionId,
          amount: pending.amount,
          requestId: String(request._id),
          customerId: String(auth.user._id),
        })
      ) {
        res.json({
          success: true,
          message: "Continue your existing payment session.",
          checkoutUrl: existing.url,
          sessionId: pending.sessionId,
          alreadyPaid: false,
          payment: serializePayment(pending),
        });
        return;
      }

      // A previous attempt may have been paid without the webhook reaching us.
      if (existing && isPaidCheckoutSession(existing)) {
        const result = await fulfillPaidCheckoutSession(existing);
        if (result.status === "paid" || result.status === "already_paid") {
          res.json({
            success: true,
            alreadyPaid: true,
            message: "This request has already been paid.",
            payment: result.payment ? serializePayment(result.payment) : serializePayment(pending),
          });
          return;
        }
        res.status(409).json({
          success: false,
          message: "This request has already been paid.",
        });
        return;
      }

      if (existing && existing.status === "open") {
        await expireCheckoutSession(stripe, pending.sessionId);
      }
      await markPaymentFailed(
        pending.sessionId,
        existing?.status === "expired"
          ? "Checkout session expired."
          : "Previous checkout session was not completed."
      );
    }

    const amountCents = toStripeAmount(finalFee);
    const metadata = {
      requestId: String(request._id),
      customerId: String(auth.user._id),
      requestNumber: request.requestNumber,
    };
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: STRIPE_CURRENCY,
            product_data: {
              name: `Waste collection payment - ${request.requestNumber}`,
            },
            unit_amount: amountCents,
          },
          quantity: 1,
        },
      ],
      customer_email: auth.user.email,
      client_reference_id: String(request._id),
      metadata,
      success_url: `${getFrontendBaseUrl()}/dashboard/payments/result?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${getFrontendBaseUrl()}/dashboard/payments/result?session_id={CHECKOUT_SESSION_ID}&cancelled=1`,
    });

    if (!session.id || !session.url) {
      res.status(502).json({
        success: false,
        message: "Stripe did not return a payment page. Please try again.",
      });
      return;
    }

    let payment;
    try {
      payment = await Payment.create({
        request: request._id,
        customer: auth.user._id,
        sessionId: session.id,
        amount: finalFee,
        method: session.payment_method_types?.join(", ") || "card",
        status: PAYMENT_STATUS.PENDING,
      });
    } catch (error) {
      await expireCheckoutSession(stripe, session.id);
      throw error;
    }

    const markedPending = await CollectionRequest.updateOne(
      {
        _id: request._id,
        customer: auth.user._id,
        status: REQUEST_STATUS.AWAITING_PAYMENT,
        paymentStatus: { $ne: PAYMENT_STATUS.PAID },
      },
      { $set: { paymentStatus: PAYMENT_STATUS.PENDING } }
    );
    if (markedPending.matchedCount === 0) {
      await markPaymentFailed(session.id, "Request is no longer awaiting payment.");
      await expireCheckoutSession(stripe, session.id);
      res.status(409).json({
        success: false,
        message: "This request can no longer be paid.",
      });
      return;
    }

    res.status(201).json({
      success: true,
      message: "Payment session created. Redirecting to Stripe Checkout.",
      checkoutUrl: session.url,
      sessionId: session.id,
      alreadyPaid: false,
      payment: serializePayment(payment),
    });
  } catch (error) {
    if (error instanceof StripeConfigError) {
      sendConfigError(res, error);
      return;
    }
    console.error("Stripe Checkout session error:", error);
    res.status(502).json({
      success: false,
      message: "Could not start the payment session. Please try again.",
    });
  }
});

// Verifies a Checkout Session directly with Stripe. The frontend success page
// only supplies the session id; it can never mark a payment as paid.
paymentRoutes.post("/verify", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const body = getBody(req);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";

  if (!sessionId) {
    res.status(400).json({ success: false, message: "Payment session id is required." });
    return;
  }

  const payment = await findOwnedPayment(sessionId, auth.user._id);
  if (!payment) {
    res.status(404).json({ success: false, message: "Payment not found." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: payment.request,
    customer: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Request not found." });
    return;
  }

  if (payment.status === PAYMENT_STATUS.PAID && request.status === REQUEST_STATUS.PAID) {
    const populated = await Payment.findById(payment._id).populate(
      "request",
      "requestNumber status finalFee"
    );
    res.json({
      success: true,
      paid: true,
      message: "Payment verified successfully.",
      payment: serializePayment((populated ?? payment) as unknown as PaymentLike),
      request: {
        _id: String(request._id),
        requestNumber: request.requestNumber,
        status: request.status,
        paymentStatus: request.paymentStatus,
      },
    });
    return;
  }

  if (request.status === REQUEST_STATUS.PAID) {
    res.status(409).json({
      success: false,
      message: "Another payment has already been completed for this request.",
    });
    return;
  }

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (error) {
    if (error instanceof StripeConfigError) {
      sendConfigError(res, error);
      return;
    }
    throw error;
  }

  try {
    const session = await retrieveCheckoutSession(stripe, payment.sessionId);
    if (!session) {
      const failed = await markPaymentFailed(
        payment.sessionId,
        "Stripe payment session was not found."
      );
      res.status(409).json({
        success: false,
        paid: false,
        message: "The payment session could not be found. Please start a new payment.",
        payment: serializePayment((failed ?? payment) as unknown as PaymentLike),
      });
      return;
    }

    if (session.status === "expired") {
      const failed = await markPaymentFailed(payment.sessionId, "Checkout session expired.");
      res.json({
        success: true,
        paid: false,
        message: "The payment session expired. You can retry payment.",
        payment: serializePayment((failed ?? payment) as unknown as PaymentLike),
        request: {
          _id: String(request._id),
          requestNumber: request.requestNumber,
          status: request.status,
          paymentStatus: request.paymentStatus,
        },
      });
      return;
    }

    if (isPaidCheckoutSession(session)) {
      const result = await fulfillPaidCheckoutSession(session);
      switch (result.status) {
        case "paid":
        case "already_paid": {
          const populated = result.payment
            ? await Payment.findById(result.payment._id).populate(
                "request",
                "requestNumber status finalFee"
              )
            : null;
          res.json({
            success: true,
            paid: true,
            message: "Payment verified successfully.",
            payment: serializePayment(
              (populated ?? result.payment ?? payment) as unknown as PaymentLike
            ),
            request: result.request
              ? {
                  _id: String(result.request._id),
                  requestNumber: result.request.requestNumber,
                  status: result.request.status,
                  paymentStatus: result.request.paymentStatus,
                }
              : null,
          });
          return;
        }
        case "already_paid_other":
          res.status(409).json({
            success: false,
            paid: false,
            message: "Another payment has already been completed for this request.",
          });
          return;
        case "mismatch":
          res.status(400).json({
            success: false,
            paid: false,
            message: "Stripe payment details did not match this request.",
          });
          return;
        case "not_eligible":
          res.status(409).json({
            success: false,
            paid: false,
            message: "This request can no longer be marked as paid.",
          });
          return;
        case "not_found":
          res.status(404).json({ success: false, message: "Payment not found." });
          return;
        default:
          res.json({
            success: true,
            paid: false,
            message: "Payment is not completed yet.",
            payment: serializePayment(payment as unknown as PaymentLike),
          });
          return;
      }
    }

    const processing = session.status === "complete";
    res.json({
      success: true,
      paid: false,
      message: processing
        ? "Payment is still being processed. Please check again shortly."
        : "Payment is not completed yet. Complete the payment in Stripe Checkout.",
      payment: serializePayment(payment as unknown as PaymentLike),
      request: {
        _id: String(request._id),
        requestNumber: request.requestNumber,
        status: request.status,
        paymentStatus: request.paymentStatus,
      },
    });
  } catch (error) {
    console.error("Stripe payment verification error:", error);
    res.status(502).json({
      success: false,
      message: "Could not verify the payment with Stripe. Please try again.",
    });
  }
});

// Cancels/fails the current pending attempt so the customer can retry. A paid
// attempt is never changed here.
paymentRoutes.post("/cancel", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const body = getBody(req);
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";

  if (!sessionId) {
    res.status(400).json({ success: false, message: "Payment session id is required." });
    return;
  }

  const payment = await findOwnedPayment(sessionId, auth.user._id);
  if (!payment) {
    res.status(404).json({ success: false, message: "Payment not found." });
    return;
  }
  if (payment.status === PAYMENT_STATUS.PAID) {
    res.status(409).json({
      success: false,
      message: "A completed payment cannot be cancelled.",
    });
    return;
  }
  if (payment.status === PAYMENT_STATUS.FAILED) {
    res.json({
      success: true,
      message: "Payment attempt is already closed. You can retry payment.",
      payment: serializePayment(payment as unknown as PaymentLike),
    });
    return;
  }

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (error) {
    if (error instanceof StripeConfigError) {
      sendConfigError(res, error);
      return;
    }
    throw error;
  }

  try {
    const session = await retrieveCheckoutSession(stripe, payment.sessionId);
    if (session && isPaidCheckoutSession(session)) {
      const result = await fulfillPaidCheckoutSession(session);
      if (result.status === "paid" || result.status === "already_paid") {
        res.status(409).json({
          success: false,
          paid: true,
          message: "This payment was already completed and cannot be cancelled.",
          payment: result.payment
            ? serializePayment(result.payment as unknown as PaymentLike)
            : serializePayment(payment as unknown as PaymentLike),
        });
        return;
      }
    }

    if (session?.status === "open") {
      await expireCheckoutSession(stripe, payment.sessionId);
    }
    const failed = await markPaymentFailed(payment.sessionId, "Payment cancelled by customer.");
    res.json({
      success: true,
      message: "Payment cancelled. You can retry when ready.",
      payment: serializePayment((failed ?? payment) as unknown as PaymentLike),
    });
  } catch (error) {
    console.error("Stripe payment cancellation error:", error);
    res.status(502).json({
      success: false,
      message: "Could not cancel the payment session. Please try again.",
    });
  }
});

// Stripe webhook signature verification requires the raw request body. This
// handler is registered in server.ts before express.json().
export async function paymentWebhookHandler(req: Request, res: Response): Promise<void> {
  const signature = req.header("stripe-signature");
  if (!signature) {
    res.status(400).json({ success: false, message: "Missing Stripe signature." });
    return;
  }
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ success: false, message: "Invalid Stripe webhook payload." });
    return;
  }

  let event: Stripe.Event;
  try {
    const stripe = getStripe();
    const webhookSecret = getStripeWebhookSecret();
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (error) {
    if (error instanceof StripeConfigError) {
      sendConfigError(res, error);
      return;
    }
    res.status(400).json({ success: false, message: "Invalid Stripe webhook signature." });
    return;
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (isPaidCheckoutSession(session)) {
          await fulfillPaidCheckoutSession(session);
        }
        break;
      }
      case "checkout.session.async_payment_failed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.id) await markPaymentFailed(session.id, "Stripe payment failed.");
        break;
      }
      case "checkout.session.expired": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.id) await markPaymentFailed(session.id, "Checkout session expired.");
        break;
      }
      default:
        break;
    }

    res.json({ received: true });
  } catch (error) {
    console.error("Stripe webhook handling error:", error);
    // A 500 tells Stripe to retry the event later.
    res.status(500).json({ success: false, message: "Webhook processing failed." });
  }
}

// Customer payment history (own records only).
paymentRoutes.get("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const { page, limit, skip } = getPagination(req.query as Record<string, unknown>, 10);
  const filter = { customer: auth.user._id };

  const [payments, total] = await Promise.all([
    Payment.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate("request", "requestNumber status finalFee")
      .lean(),
    Payment.countDocuments(filter),
  ]);

  res.json({
    success: true,
    payments: payments.map((payment) => serializePayment(payment as unknown as PaymentLike)),
    pagination: {
      page,
      limit,
      total,
      totalPages: getTotalPages(total, limit),
    },
  });
});

// Payment details for the View Details dialog (own records only).
paymentRoutes.get("/:id", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid payment id." });
    return;
  }

  const payment = await Payment.findOne({
    _id: id,
    customer: auth.user._id,
  })
    .populate("request", "requestNumber status finalFee")
    .lean();

  if (!payment) {
    res.status(404).json({ success: false, message: "Payment not found." });
    return;
  }

  res.json({
    success: true,
    payment: serializePayment(payment as unknown as PaymentLike),
  });
});
