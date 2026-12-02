import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";

const [url, microphoneWav] = process.argv.slice(2);
assert(url, "Pass the running app URL and optionally a microphone WAV file.");
const { origin } = new URL(url);
const chatUrl = new URL("/api/chat", origin).href;
const voiceMessage = "please refund my order";
const draft = "The order ID is ORD-1002.";
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

function readEvents(body) {
  return body.split("\n\n").filter((frame) => frame.startsWith("data: ")).map((frame) => JSON.parse(frame.slice(6)));
}

const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--use-fake-device-for-media-stream",
    ...(microphoneWav ? [`--use-file-for-fake-audio-capture=${resolve(microphoneWav)}%noloop`] : []),
  ],
});
try {
  const context = await browser.newContext();
  await context.grantPermissions(["microphone"], { origin });
  if (bypass) {
    const authorization = await context.request.get(origin, {
      headers: {
        "x-vercel-protection-bypass": bypass,
        "x-vercel-set-bypass-cookie": "true",
      },
      maxRedirects: 0,
    });
    assert(authorization.ok() || authorization.status() === 302 || authorization.status() === 307,
      `Vercel authentication returned HTTP ${authorization.status()}.`);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.addInitScript(({ nativeSpeech }) => {
    const monitor = { started: [], cancelled: 0, speaking: false };
    window.voiceSmoke = monitor;
    const synth = window.speechSynthesis;
    const speak = synth.speak.bind(synth);
    const cancel = synth.cancel.bind(synth);
    synth.speak = (utterance) => {
      utterance.addEventListener("start", () => {
        monitor.started.push(utterance.text);
        monitor.speaking = true;
      });
      utterance.addEventListener("end", () => { monitor.speaking = false; });
      if (nativeSpeech) speak(utterance);
      else utterance.dispatchEvent(new Event("start"));
    };
    synth.cancel = () => {
      monitor.cancelled += 1;
      monitor.speaking = false;
      cancel();
    };
    if (!nativeSpeech) {
      window.SpeechRecognition = class {
        getResult = ({ detail }) => { this.onresult?.({ results: [detail] }); };
        start() { window.addEventListener("voice-smoke-result", this.getResult); }
        abort() { window.removeEventListener("voice-smoke-result", this.getResult); }
      };
    }
  }, { nativeSpeech: Boolean(microphoneWav) });

  const requests = [];
  page.on("request", (request) => {
    if (request.url() === chatUrl && request.method() === "POST") requests.push(request.postDataJSON());
  });
  const navigation = await page.goto(origin);
  assert.equal(navigation.status(), 200, "The app URL must be accessible to the test browser.");
  const input = page.getByRole("textbox");
  const mic = page.getByRole("button", { name: "Microphone", exact: true });
  const stop = page.getByRole("button", { name: "Stop voice reply", exact: true });
  const retry = page.getByRole("button", { name: "Retry message", exact: true });
  await input.fill("My purchase email is owen.final@example.com.");
  await input.press("Enter");
  await page.getByText(/Tell me which order you want help with/).waitFor();
  await input.fill(draft);

  // Let the server commit the voice turn, then give the browser only its progress frames.
  let committed;
  await page.route(chatUrl, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const events = readEvents(await response.text());
    committed = events.find(({ type }) => type === "final")?.result;
    const body = events.filter(({ type }) => type === "progress")
      .map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    await route.fulfill({ contentType: "text/event-stream", body });
  }, { times: 1 });

  await mic.click();
  await page.getByText("Listening…", { exact: true }).waitFor();
  const canvas = page.locator("canvas");
  await canvas.waitFor();
  if (microphoneWav) {
    await page.waitForFunction(() => {
      const waveform = document.querySelector("canvas");
      const context = waveform?.getContext("2d");
      return context?.getImageData(0, 0, waveform.width, 10).data.some((value, index) => index % 4 === 3 && value > 0);
    });
  } else {
    const dictate = (transcript, isFinal) => page.evaluate(({ transcript, isFinal }) => {
      window.dispatchEvent(new CustomEvent("voice-smoke-result", { detail: { 0: { transcript }, isFinal } }));
    }, { transcript, isFinal });
    await dictate("please refund", false);
    await page.getByText("please refund", { exact: true }).waitFor();
    await dictate(voiceMessage, true);
  }
  await retry.waitFor();
  assert(committed, "The dropped stream must have a committed reply on the server.");
  assert(requests[1].conversationId, "Voice must continue the initial typed conversation.");
  assert.equal(committed.conversationId, requests[1].conversationId);
  assert.equal((await page.evaluate(() => window.voiceSmoke.started)).length, 0);
  assert.equal(await input.inputValue(), draft);
  assert.equal(requests[1].message.toLowerCase().replace(/[.!?]$/, ""), voiceMessage);

  await retry.click();
  await page.waitForFunction(() => window.voiceSmoke.speaking);
  assert.deepEqual(requests[2], requests[1], "Retry must replay the original voice turn.");
  assert.deepEqual(await page.evaluate(() => window.voiceSmoke.started), [committed.assistantMessage]);
  assert.equal(await input.inputValue(), draft);
  await stop.click();
  await page.waitForFunction(() => window.voiceSmoke.cancelled === 1 && !window.speechSynthesis.speaking);
  assert.equal(await page.evaluate(() => window.voiceSmoke.speaking), false);

  const followUp = page.waitForRequest((request) => request.url() === chatUrl && request.method() === "POST");
  await input.press("Enter");
  await followUp;
  assert.equal(requests[3].conversationId, committed.conversationId);
  assert.equal(requests[3].message, draft);
  assert.notEqual(requests[3].turnId, requests[2].turnId);
  await page.getByText("Final sale items are not refundable under the refund policy.", { exact: false }).waitFor();
  await page.getByText("Rules: R002", { exact: true }).first().waitFor();
  assert.equal(requests.length, 4);
  assert.equal((await page.evaluate(() => window.voiceSmoke.started)).length, 1);
  console.log(`Voice retry and return to chat passed with ${microphoneWav ? "native Chrome speech" : "controlled speech events"}.`);
} finally {
  await browser.close();
}
