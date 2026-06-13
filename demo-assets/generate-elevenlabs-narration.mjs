import { readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(root, "demo-assets", "loom-script-short.md");
const outputPath = path.join(root, "demo-assets", "loopp-demo-narration.mp3");

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;

  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key]) continue;
    process.env[key] = rawValue.replace(/^["']|["']$/g, "");
  }
}

loadEnvFile(path.join(root, ".env.local"));

const apiKey = process.env.ELEVENLABS_API_KEY;
const voiceId = process.env.ELEVENLABS_VOICE_ID ?? "JBFqnCBsd6RMkjVDRZzb";
const modelId = process.env.ELEVENLABS_MODEL_ID ?? "eleven_multilingual_v2";

if (!apiKey) {
  console.error("Missing ELEVENLABS_API_KEY. Add it to .env.local or export it before running this script.");
  console.error("Optional: set ELEVENLABS_VOICE_ID and ELEVENLABS_MODEL_ID to customize the narration.");
  process.exit(1);
}

const markdown = await readFile(scriptPath, "utf8");
const text = markdown
  .replace(/^# .+$/m, "")
  .replace(/\*\*/g, "")
  .trim();

const response = await fetch(
  `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`,
  {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text,
      model_id: modelId,
      voice_settings: {
        stability: 0.58,
        similarity_boost: 0.78,
        style: 0.18,
        use_speaker_boost: true,
      },
    }),
  },
);

if (!response.ok) {
  const errorText = await response.text();
  throw new Error(`ElevenLabs request failed: ${response.status} ${response.statusText}\n${errorText}`);
}

const audio = Buffer.from(await response.arrayBuffer());
await writeFile(outputPath, audio);
console.log(`Saved narration to ${outputPath}`);
