# Loopp Demo Narration - Short Version

Hi, this is my demo of the Loopp AI Refund Agent.

This is a policy-grounded support agent for ecommerce refund requests. On the left is the live customer chat. On the right is the admin trace, where I can inspect tool inputs and outputs, retries, latency, estimated token cost, and matched policy rules.

I will keep this focused on four scenarios: a successful refund, an escalation, a multi-item return, and one retry case that shows how I would debug the agent from logs.

First, I will run Eligible refund.

This is the happy path. The customer provides a valid email and order ID. The agent parses the message, reads the refund policy, verifies order ownership, evaluates the request, drafts the response, verifies the response, and persists the result. The final decision is approved, and the trace shows the full agent loop end to end.

Next, I will run Over $500 escalation.

This request has valid customer and order information, but the refund amount is above the automatic approval threshold. Instead of approving it, the agent escalates to human review. In the trace, I can see the policy evaluation step, the matched high-value refund rule, the latency for each step, and the estimated token cost for the run.

Now I will run Mixed cart partial refund.

This order contains multiple products: one item is eligible, and one item is final sale. The agent does not treat the whole cart as all or nothing. It approves the refundable item and denies the excluded item. This shows the policy engine can make item-level decisions using verified order data.

Now I will run Tool retry demo.

This is the debugging scenario. The customer provides valid information: lucas.missing@example.com and order ORD-1012. The trace shows the agent parsing the request and selecting the tools needed to investigate it.

Here, verifyOrderOwnership fails once with a simulated transient verification timeout. In the admin trace, I can inspect the failed tool call, the input JSON, the error message, latency, and retry count. The same tool is then retried with the same input and succeeds with retry one.

That tells me this was not missing user information. It was a transient tool failure. In production, I would start debugging the verification service or CRM lookup path, then correlate this trace with backend logs using request IDs and timestamps.

After the retry succeeds, the policy evaluation returns escalated with rule R009, because this is a delivered order with a missing package claim. The response is drafted, verified against the policy result, and persisted.

The biggest takeaway from this project is that agent reliability is not just about the final answer. It is about the system around the answer: tool boundaries, verified facts, policy evaluation, response verification, and an inspectable trace.

Before production, I would add PII redaction in traces, structured error categories, correlation IDs across the app and backend services, alerting for repeated tool failures, persistent trace search, and OpenTelemetry or LangSmith-style observability.

That is the core application demo: a successful agent loop, policy-based escalation, item-level refund handling, and a retry trace that shows how the application can be debugged instead of treated like a black box.
