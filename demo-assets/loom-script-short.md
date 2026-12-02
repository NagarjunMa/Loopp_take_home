# Loopp walkthrough

Record the working deployment with your webcam visible. Aim for roughly seven minutes.

| Time | Screen action | What to explain |
| --- | --- | --- |
| 0:00–0:45 | Open the home page. Show chat, voice controls, demo scenarios, and Admin Trace. | Loopp is a refund support agent. It keeps conversation context, checks order ownership, and uses written policy before issuing a decision. |
| 0:45–2:00 | In desktop Chrome, turn on the mic and say “What is the refund window for Gold members?” Show the waveform and partial transcript. Stop the spoken reply while it is playing. Open the policy step in Admin Trace. | The voice transcript follows the same chat route as text. The reply comes from the cited policy section. Admin Trace shows the source and pgvector similarity score. |
| 2:00–3:30 | Start a fresh conversation. Send “Please refund my order. My purchase email is maya.chen@example.com.” After the agent asks for the order ID, say “Order ORD-1001” using the mic. | The second turn keeps the email from the first. The agent verifies ownership, checks item eligibility, confirms the support tier and mock contract, and returns a simulated ticket. |
| 3:30–4:30 | Ask “Do Gold members get reimbursed for international return shipping?” Show the escalation and empty policy match. | This topic is outside the policy corpus. Loopp sends it to human review. |
| 4:30–5:45 | Run **Tool retry demo**. Expand Admin Trace and walk through the failed ownership attempt, retry, and escalation. Collapse and reopen the panel. | The ownership failure in this scenario is simulated. Point out latency, retry count, and the matched rule. Explain how the model deadline and one retry on HTTP 429 fall back to deterministic tool selection. |
| 5:45–7:00 | Show the graph, policy Markdown, and pgvector migration in GitHub. | Explain the boundary between retrieving general policy answers and applying verified refund rules. Mention the deterministic vectors, limited paraphrase coverage, and the shared chat state. |

Record from a deployment that shows a pgvector score for the Gold question. Verify that the Loom sharing setting lets the reviewer open it, and include the GitHub, Vercel, and Loom links in the submission reply.
