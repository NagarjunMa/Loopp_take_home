import type { Customer, DecisionStatus, OrderBundle, OrderOwnershipVerification } from "@/lib/db/types";
import {
  HUMAN_REVIEW_THRESHOLD_CENTS,
  REFUND_WINDOW_DAYS,
  type RefundRuleId,
} from "@/lib/policy/rules";

export type RefundRequestFacts = {
  customer: Customer | null;
  orderBundle: OrderBundle | null;
  requesterEmail?: string;
  reason?: string;
  requestedItemNames?: string[];
  today?: Date;
  verification?: OrderOwnershipVerification;
};

export type PolicyEvaluation = {
  status: DecisionStatus;
  amountCents: number;
  ruleIds: RefundRuleId[];
  eligibleItemIds: string[];
  deniedItemIds: string[];
  explanation: string;
};

const missingPackageClaim = /\b(?:missing|(?:never|not) received|did(?: not|n['’]t) (?:receive|arrive)|never arrived|(?:has|have)(?: not|n['’]t) (?:received|arrived)|lost|stolen)\b/i;
const defectReasons = ["defect", "defective", "broken", "damaged", "cracked", "doesn't work", "does not work"];

export function reportsMissingPackage(reason: string) {
  return missingPackageClaim.test(reason);
}

function daysBetween(start: Date, end: Date) {
  return Math.floor((end.getTime() - start.getTime()) / 86_400_000);
}

function includesAny(value: string | undefined, needles: string[]) {
  const normalized = value?.toLowerCase() ?? "";
  return needles.some((needle) => normalized.includes(needle));
}

function unique<T>(items: T[]) {
  return Array.from(new Set(items));
}

function verificationExplanation(status: NonNullable<RefundRequestFacts["verification"]>["status"], safeMessage: string) {
  if (status === "missing_email") {
    return "I need the email address used for the purchase before I can verify the order or evaluate the refund.";
  }

  if (status === "missing_order_id") {
    return "I need the order number before I can evaluate the refund.";
  }

  if (status === "customer_not_found") {
    return "I could not verify an account with the details provided. Please check the purchase email or provide the order number.";
  }

  if (status === "order_not_found") {
    return "I could not verify an order with the details provided. Please check the order number and purchase email.";
  }

  if (status === "ownership_mismatch") {
    return "The provided details do not verify ownership of this order, so I cannot proceed with this refund request.";
  }

  return safeMessage;
}

export function evaluateRefundPolicy(facts: RefundRequestFacts): PolicyEvaluation {
  const verifiedCustomer = facts.verification?.status === "verified" ? facts.verification.customer : facts.customer;
  const verifiedOrderBundle = facts.verification?.status === "verified" ? facts.verification.verifiedOrder : facts.orderBundle;
  const { requesterEmail, reason } = facts;
  const ruleIds: RefundRuleId[] = [];

  if (facts.verification && facts.verification.status !== "verified") {
    const isMismatch = facts.verification.status === "ownership_mismatch";
    return {
      status: isMismatch ? "denied" : "needs_info",
      amountCents: 0,
      ruleIds: [isMismatch ? "R008" : "R010"],
      eligibleItemIds: [],
      deniedItemIds: [],
      explanation: verificationExplanation(facts.verification.status, facts.verification.safeMessage),
    };
  }

  if (!verifiedCustomer || !verifiedOrderBundle) {
    return {
      status: "needs_info",
      amountCents: 0,
      ruleIds: ["R010"],
      eligibleItemIds: [],
      deniedItemIds: [],
      explanation: "More customer or order information is required before a refund decision can be made.",
    };
  }

  const customer = verifiedCustomer;
  const { order, items } = verifiedOrderBundle;

  if (requesterEmail && requesterEmail.toLowerCase() !== customer.email.toLowerCase()) {
    return {
      status: "denied",
      amountCents: 0,
      ruleIds: ["R008"],
      eligibleItemIds: [],
      deniedItemIds: items.map((item) => item.id),
      explanation: "The requester email does not match the order owner.",
    };
  }

  if (order.customerId !== customer.id) {
    return {
      status: "denied",
      amountCents: 0,
      ruleIds: ["R008"],
      eligibleItemIds: [],
      deniedItemIds: items.map((item) => item.id),
      explanation: "The order belongs to a different customer.",
    };
  }

  if (customer.riskFlags.length > 0) {
    return {
      status: "escalated",
      amountCents: 0,
      ruleIds: ["R007"],
      eligibleItemIds: [],
      deniedItemIds: items.map((item) => item.id),
      explanation: "This account has risk flags and requires human review.",
    };
  }

  if (order.refundStatus === "refunded") {
    return {
      status: "denied",
      amountCents: 0,
      ruleIds: ["R006"],
      eligibleItemIds: [],
      deniedItemIds: items.map((item) => item.id),
      explanation: "This order has already been refunded.",
    };
  }

  if (!order.deliveredAt) {
    return {
      status: "needs_info",
      amountCents: 0,
      ruleIds: ["R010"],
      eligibleItemIds: [],
      deniedItemIds: [],
      explanation: "The order does not have a delivery date, so eligibility cannot be confirmed.",
    };
  }

  if (reportsMissingPackage(reason ?? "") && order.status === "delivered") {
    return {
      status: "escalated",
      amountCents: 0,
      ruleIds: ["R009"],
      eligibleItemIds: [],
      deniedItemIds: [],
      explanation: "Missing package claims on delivered orders require human review.",
    };
  }

  const today = facts.today ?? new Date("2026-06-10T12:00:00.000Z");
  const deliveredAt = new Date(`${order.deliveredAt}T12:00:00.000Z`);
  if (daysBetween(deliveredAt, today) > REFUND_WINDOW_DAYS) {
    return {
      status: "denied",
      amountCents: 0,
      ruleIds: ["R001"],
      eligibleItemIds: [],
      deniedItemIds: items.map((item) => item.id),
      explanation: `The order was delivered more than ${REFUND_WINDOW_DAYS} days ago.`,
    };
  }

  const eligibleItemIds: string[] = [];
  const deniedItemIds: string[] = [];

  for (const item of items) {
    if (item.finalSale) {
      ruleIds.push("R002");
      deniedItemIds.push(item.id);
      continue;
    }

    if (item.digital || item.category === "gift_card") {
      ruleIds.push("R003");
      deniedItemIds.push(item.id);
      continue;
    }

    if (item.personalized) {
      if (includesAny(reason, defectReasons)) {
        return {
          status: "escalated",
          amountCents: 0,
          ruleIds: ["R004"],
          eligibleItemIds: [],
          deniedItemIds: [],
          explanation: "Defect claims for personalized items require human review.",
        };
      }
      ruleIds.push("R004");
      deniedItemIds.push(item.id);
      continue;
    }

    eligibleItemIds.push(item.id);
  }

  const amountCents = items
    .filter((item) => eligibleItemIds.includes(item.id))
    .reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);

  if (amountCents > HUMAN_REVIEW_THRESHOLD_CENTS) {
    return {
      status: "escalated",
      amountCents,
      ruleIds: unique([...ruleIds, "R005"]),
      eligibleItemIds,
      deniedItemIds,
      explanation: "The eligible refund amount exceeds $500 and requires human review.",
    };
  }

  if (eligibleItemIds.length === 0) {
    const denialReason = ruleIds.includes("R002")
      ? "Final sale items are not refundable under the refund policy."
      : ruleIds.includes("R003")
        ? "Delivered digital goods and gift cards are not refundable under the refund policy."
        : ruleIds.includes("R004")
          ? "Personalized items are not refundable unless there is a defect that requires human review."
          : "No requested items are refundable under the policy.";

    return {
      status: "denied",
      amountCents: 0,
      ruleIds: unique(ruleIds.length ? ruleIds : ["R010"]),
      eligibleItemIds,
      deniedItemIds,
      explanation: denialReason,
    };
  }

  return {
    status: "approved",
    amountCents,
    ruleIds: unique([...ruleIds, "R001"]),
    eligibleItemIds,
    deniedItemIds,
    explanation: deniedItemIds.length
      ? "A partial refund is approved for eligible items; excluded items are denied by policy."
      : "The order is within the refund window and has no refund exclusions.",
  };
}
