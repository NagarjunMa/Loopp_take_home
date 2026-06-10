import { describe, expect, it } from "vitest";
import { POST } from "@/app/api/chat/route";

describe("POST /api/chat", () => {
  it("creates a conversation and returns trace events", async () => {
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        body: JSON.stringify({
          scenarioId: "eligible-refund",
          message: "Maya at maya.chen@example.com wants a refund for ORD-1001.",
        }),
      }),
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.conversationId).toBeTruthy();
    expect(data.decision.status).toBe("approved");
    expect(data.trace.length).toBeGreaterThan(0);
    expect(JSON.stringify(data)).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  });
});
