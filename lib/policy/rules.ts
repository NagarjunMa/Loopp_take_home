export const REFUND_WINDOW_DAYS = 30;
export const HUMAN_REVIEW_THRESHOLD_CENTS = 50000;

export const refundRules = {
  R001: "Refunds are allowed only within 30 days of delivery.",
  R002: "Final sale items are never refundable.",
  R003: "Digital goods and gift cards are non-refundable once delivered.",
  R004: "Personalized items are non-refundable unless the customer reports a defect, in which case the request must be escalated.",
  R005: "Refunds over $500 require human escalation.",
  R006: "Orders that are already refunded cannot be refunded again.",
  R007: "Fraud-flagged customers require human escalation.",
  R008: "The requesting customer must match the order owner.",
  R009: "Missing package claims after delivered status require human escalation.",
  R010: "Ambiguous or incomplete requests require clarification.",
} as const;

export type RefundRuleId = keyof typeof refundRules;
