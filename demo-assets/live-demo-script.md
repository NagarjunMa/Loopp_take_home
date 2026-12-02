# Loopp live application demo | 5:45 target

Record the deployed app in desktop Chrome with screen and webcam. Before recording, allow microphone access, check playback volume, and practice stopping a spoken reply. Start in a fresh conversation. The times include clicks, listening, and letting the viewer read results. Italics are directions; quoted text is yours to say.

## 0:00–0:25 | Open on the chat

“Hi, I’m Nagarjun. I’ll walk through a customer returning a hoodie. I’ll start with an incomplete request, finish it in the same conversation, and then switch to voice to ask about the policy.”

## 0:25–1:15 | Give the agent only the order number

*Type and send:* **Please refund ORD-1001.**

*Let the clarification appear. Point to what the agent asks for.*

“The agent has an order number, but it still needs the email used for the purchase. At this point the customer hasn’t received a refund decision or a support ticket.”

*Open Admin Trace. Leave it open for the next turn.*

## 1:15–2:30 | Complete the request and inspect the action

*In the same chat, send:* **The purchase email is maya.chen@example.com.**

“Notice I’m only providing the missing email. The agent carries the order number forward from my first message. You can see the checks run in the trace while the customer waits.”

*Once the reply appears, point to the approved amount and the SUP- ticket reference. Expand the contract check.*

“The order qualifies for a refund. Before preparing a ticket, the agent also checks Maya’s Gold tier and her support contract. Those are separate decisions. An eligible order can still have an inactive support contract. Here the contract is active, so Maya gets a simulated ticket reference. No money moves in this demo.”

## 2:30–3:35 | Switch to voice and interrupt playback

*Stay in the same conversation. Turn on the mic, then speak this question and pause:* **What is the refund window for Gold members?**

*Let the viewer see the waveform and partial transcript. When the agent starts speaking, let the first phrase play, then click **Stop voice reply**.*

“I’ve stopped playback. The question and answer are still in the transcript, and the earlier ticket is still above them. I can go straight back to typing.”

## 3:35–4:40 | Show the source and the boundary

*Expand the policy lookup for the voice turn. Point to the Gold guidance source and the 30-day window.*

“For a general policy question, the app searches the written policy using pgvector. I indexed each rule or tier section separately, so the trace can point to the exact passage behind this answer. Gold members have 30 days from delivery.”

*Type and send:* **Do Gold members get reimbursed for international return shipping?**

“The refund window is documented. International shipping reimbursement is a different question. The agent can’t confirm that from the policy, so it sends the request for human review. It doesn’t promise reimbursement.”

## 4:40–5:30 | Show a retry in real time

*Choose **Tool retry demo**. This starts a new scenario. Keep Admin Trace open and send the prefilled message. Point first to the failed ownership check, then to the successful retry.*

“I’ve switched to a missing-package example. The first ownership check has a simulated timeout. Watch the retry. It succeeds, so we now know who owns the order. But the carrier shows delivery and the customer says the package never arrived. That discrepancy still needs a person.”

*Expand one relevant trace event. Let the viewer read its latency. Briefly point to the usage or estimated cost display where available.*

## 5:30–5:45 | Close on the trace

“That last case shows why I included the trace. We can see that verification recovered, and we can explain exactly why the customer still needs human review. Thanks for watching.”

**Optional, if rehearsal runs under five minutes:** After the retry, choose **Expired support contract** and send its starter. Show the eligible refund result and the absence of a ticket. Say: “This is the same distinction we saw with Maya. The order qualifies, but this customer’s contract has expired, so the agent stops before creating a ticket.” Then close.
