import { describe, expect, it } from "vitest";
import { customers, orderItems, orders } from "@/lib/fixtures/scenarios";
import { evaluateRefundPolicy } from "@/lib/policy/evaluator";

function facts(email: string, orderId: string, reason = "I want a refund") {
  const customer = customers.find((candidate) => candidate.email === email) ?? null;
  const order = orders.find((candidate) => candidate.id === orderId);
  return {
    customer,
    orderBundle: order ? { order, items: orderItems.filter((item) => item.orderId === order.id) } : null,
    requesterEmail: email,
    reason,
  };
}

describe("evaluateRefundPolicy", () => {
  it("approves a normal eligible refund", () => {
    const result = evaluateRefundPolicy(facts("maya.chen@example.com", "ORD-1001", "It does not fit."));
    expect(result.status).toBe("approved");
    expect(result.amountCents).toBe(12999);
  });

  it("denies final sale refunds", () => {
    const result = evaluateRefundPolicy(facts("owen.final@example.com", "ORD-1002"));
    expect(result.status).toBe("denied");
    expect(result.ruleIds).toContain("R002");
  });

  it("escalates refunds over 500 dollars", () => {
    const result = evaluateRefundPolicy(facts("lena.highvalue@example.com", "ORD-1003"));
    expect(result.status).toBe("escalated");
    expect(result.ruleIds).toContain("R005");
  });

  it("denies orders outside the refund window", () => {
    const result = evaluateRefundPolicy(facts("noah.late@example.com", "ORD-1004"));
    expect(result.status).toBe("denied");
    expect(result.ruleIds).toContain("R001");
  });

  it("denies already-refunded orders", () => {
    const result = evaluateRefundPolicy(facts("ava.refunded@example.com", "ORD-1005"));
    expect(result.status).toBe("denied");
    expect(result.ruleIds).toContain("R006");
  });

  it("escalates fraud-flagged customers", () => {
    const result = evaluateRefundPolicy(facts("ethan.risk@example.com", "ORD-1010"));
    expect(result.status).toBe("escalated");
    expect(result.ruleIds).toContain("R007");
  });

  it("handles mixed carts with a partial approval", () => {
    const result = evaluateRefundPolicy(facts("sophia.mixed@example.com", "ORD-1009"));
    expect(result.status).toBe("approved");
    expect(result.amountCents).toBe(6900);
    expect(result.ruleIds).toContain("R002");
  });

  it("returns needs_info when required facts are missing", () => {
    const result = evaluateRefundPolicy({ customer: null, orderBundle: null });
    expect(result.status).toBe("needs_info");
    expect(result.ruleIds).toContain("R010");
  });

  it("returns needs_info for missing ownership email without item-level policy leakage", () => {
    const result = evaluateRefundPolicy({
      customer: null,
      orderBundle: null,
      verification: {
        status: "missing_email",
        orderId: "ORD-1002",
        safeMessage: "I need the email address used for the purchase before I can verify this order or evaluate the refund.",
      },
    });

    expect(result.status).toBe("needs_info");
    expect(result.ruleIds).toEqual(["R010"]);
    expect(result.explanation).toMatch(/email address used for the purchase/i);
  });

  it("denies ownership mismatch before item policy evaluation", () => {
    const result = evaluateRefundPolicy({
      customer: null,
      orderBundle: null,
      verification: {
        status: "ownership_mismatch",
        orderId: "ORD-1002",
        safeMessage: "I could not verify that the provided email matches this order, so I cannot proceed with this refund request.",
      },
    });

    expect(result.status).toBe("denied");
    expect(result.ruleIds).toEqual(["R008"]);
  });
});
