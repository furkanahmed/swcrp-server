import type Stripe from "stripe";
import { NOTIFICATION_TYPES, PAYMENT_STATUS, REQUEST_STATUS } from "../constants";
import { CollectionRequest } from "../models/CollectionRequest";
import { Payment, type IPayment } from "../models/Payment";
import { notify } from "../utils/notify";
import {
  doesStripeSessionMatchPayment,
  getStripePaymentMethod,
  getStripeTransactionId,
  isPaidCheckoutSession,
} from "../utils/payment";

export type FulfillmentStatus =
  | "paid"
  | "already_paid"
  | "already_paid_other"
  | "not_paid"
  | "not_eligible"
  | "mismatch"
  | "not_found";

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Marks a pending payment attempt as failed and leaves the request waiting for
 * payment so the Customer can retry. A PAID payment is never changed here.
 */
export async function markPaymentFailed(sessionId: string, reason: string) {
  const payment = await Payment.findOneAndUpdate(
    { sessionId, status: PAYMENT_STATUS.PENDING },
    {
      $set: { status: PAYMENT_STATUS.FAILED, failureReason: reason },
      $unset: { paidAt: 1 },
    },
    { new: true }
  );

  // Already PAID or already handled: do not touch the request again.
  if (!payment) return Payment.findOne({ sessionId });

  // Another payment attempt may already be pending, so do not overwrite the
  // request's payment status in that case.
  const anotherPending = await Payment.exists({
    request: payment.request,
    status: PAYMENT_STATUS.PENDING,
    _id: { $ne: payment._id },
  });

  if (!anotherPending) {
    await CollectionRequest.updateOne(
      {
        _id: payment.request,
        customer: payment.customer,
        status: REQUEST_STATUS.AWAITING_PAYMENT,
        paymentStatus: { $ne: PAYMENT_STATUS.PAID },
      },
      { $set: { paymentStatus: PAYMENT_STATUS.FAILED } }
    );
  }

  return payment;
}

/**
 * Fulfils a verified paid Checkout Session exactly once. Both the webhook and
 * the success-page verification call this function, so duplicate events or
 * parallel requests cannot create a second successful payment or notification.
 */
export async function fulfillPaidCheckoutSession(session: Stripe.Checkout.Session) {
  const payment = await Payment.findOne({ sessionId: session.id });
  if (!payment) {
    return { status: "not_found" as FulfillmentStatus, payment: null, request: null };
  }

  const request = await CollectionRequest.findById(payment.request).select(
    "requestNumber customer status paymentStatus"
  );
  if (!request) {
    return { status: "not_found" as FulfillmentStatus, payment, request: null };
  }

  // Duplicate webhook/verify calls return the stored result without notifying
  // again. If a previous run saved PAID on the payment but stopped before the
  // request update, finish that request transition once.
  if (payment.status === PAYMENT_STATUS.PAID) {
    if (request.status === REQUEST_STATUS.PAID) {
      return { status: "already_paid" as FulfillmentStatus, payment, request };
    }

    const paidAt = payment.paidAt ?? new Date();
    const recoveredRequest = await CollectionRequest.findOneAndUpdate(
      {
        _id: payment.request,
        customer: payment.customer,
        status: REQUEST_STATUS.AWAITING_PAYMENT,
        paymentStatus: { $ne: PAYMENT_STATUS.PAID },
      },
      {
        $set: {
          status: REQUEST_STATUS.PAID,
          paymentStatus: PAYMENT_STATUS.PAID,
        },
        $push: {
          statusHistory: {
            status: REQUEST_STATUS.PAID,
            changedAt: paidAt,
            note: `Payment of ${payment.amount.toFixed(2)} USD was verified through Stripe.`,
          },
        },
      },
      { new: true, runValidators: true }
    );

    if (recoveredRequest) {
      try {
        await notify({
          userId: recoveredRequest.customer,
          type: NOTIFICATION_TYPES.PAYMENT_COMPLETED,
          title: "Payment completed",
          message: `Your payment of ${payment.amount.toFixed(2)} USD for request ${recoveredRequest.requestNumber} was successful.`,
          requestId: recoveredRequest._id,
        });
      } catch (error) {
        console.error("Payment completion notification failed:", error);
      }
      return { status: "paid" as FulfillmentStatus, payment, request: recoveredRequest };
    }

    const latestRequest = await CollectionRequest.findById(payment.request).select(
      "requestNumber customer status paymentStatus"
    );
    return {
      status:
        latestRequest?.status === REQUEST_STATUS.PAID
          ? ("already_paid" as FulfillmentStatus)
          : ("not_eligible" as FulfillmentStatus),
      payment,
      request: latestRequest ?? request,
    };
  }

  if (!isPaidCheckoutSession(session)) {
    return { status: "not_paid" as FulfillmentStatus, payment, request };
  }

  const matches = doesStripeSessionMatchPayment(session, {
    sessionId: payment.sessionId,
    amount: payment.amount,
    requestId: String(payment.request),
    customerId: String(payment.customer),
  });
  if (!matches) {
    const failedPayment = await markPaymentFailed(
      payment.sessionId,
      "Stripe payment details did not match this request."
    );
    return { status: "mismatch" as FulfillmentStatus, payment: failedPayment ?? payment, request };
  }

  const paidAt = new Date();
  const transactionId = getStripeTransactionId(session);
  const method = getStripePaymentMethod(session);

  // The partial unique index on { request, status: PAID } prevents a second
  // successful payment for the same request even under concurrent requests.
  let paidPayment;
  try {
    paidPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, status: { $ne: PAYMENT_STATUS.PAID } },
      {
        $set: {
          status: PAYMENT_STATUS.PAID,
          transactionId,
          method,
          paidAt,
        },
        $unset: { failureReason: 1 },
      },
      { new: true, runValidators: true }
    );
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const failedPayment = await markPaymentFailed(
        payment.sessionId,
        "Another payment has already been completed for this request."
      );
      return {
        status: "already_paid_other" as FulfillmentStatus,
        payment: failedPayment ?? payment,
        request,
      };
    }
    throw error;
  }

  if (!paidPayment) {
    const currentPayment = await Payment.findById(payment._id);
    if (currentPayment?.status === PAYMENT_STATUS.PAID) {
      return { status: "already_paid" as FulfillmentStatus, payment: currentPayment, request };
    }
    return { status: "not_paid" as FulfillmentStatus, payment: currentPayment ?? payment, request };
  }

  // Conditional update: only an AWAITING_PAYMENT request can become PAID.
  const updatedRequest = await CollectionRequest.findOneAndUpdate(
    {
      _id: payment.request,
      customer: payment.customer,
      status: REQUEST_STATUS.AWAITING_PAYMENT,
      paymentStatus: { $ne: PAYMENT_STATUS.PAID },
    },
    {
      $set: {
        status: REQUEST_STATUS.PAID,
        paymentStatus: PAYMENT_STATUS.PAID,
      },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.PAID,
          changedAt: paidAt,
          note: `Payment of ${payment.amount.toFixed(2)} USD was verified through Stripe.`,
        },
      },
    },
    { new: true, runValidators: true }
  );

  if (!updatedRequest) {
    const latestRequest = await CollectionRequest.findById(payment.request).select(
      "requestNumber customer status paymentStatus"
    );
    if (latestRequest?.status === REQUEST_STATUS.PAID) {
      return {
        status: "already_paid" as FulfillmentStatus,
        payment: paidPayment,
        request: latestRequest,
      };
    }

    // The request is no longer awaiting payment. Do not leave a successful
    // payment attached to a request that could not be marked paid.
    const failedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, status: PAYMENT_STATUS.PAID },
      {
        $set: {
          status: PAYMENT_STATUS.FAILED,
          failureReason: "Request could not be marked paid because its status changed.",
        },
        $unset: { paidAt: 1 },
      },
      { new: true }
    );
    return {
      status: "not_eligible" as FulfillmentStatus,
      payment: failedPayment ?? paidPayment,
      request: latestRequest,
    };
  }

  // Notification is sent once after the successful request update. A failed
  // notification must not roll back a verified payment.
  try {
    await notify({
      userId: updatedRequest.customer,
      type: NOTIFICATION_TYPES.PAYMENT_COMPLETED,
      title: "Payment completed",
      message: `Your payment of ${payment.amount.toFixed(2)} USD for request ${updatedRequest.requestNumber} was successful.`,
      requestId: updatedRequest._id,
    });
  } catch (error) {
    console.error("Payment completion notification failed:", error);
  }

  return { status: "paid" as FulfillmentStatus, payment: paidPayment, request: updatedRequest };
}

export function paymentTransactionReference(payment: Pick<IPayment, "transactionId" | "sessionId">) {
  return payment.transactionId || payment.sessionId;
}
