const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  "gpt-4.1-mini": { input: 0.0000004, output: 0.0000016 },
  "gpt-4o-mini": { input: 0.00000015, output: 0.0000006 },
};

export function estimateTokens(text: string) {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateCostUsd(inputTokens: number, outputTokens: number, model = process.env.OPENAI_MODEL ?? "gpt-4.1-mini") {
  const price = MODEL_PRICES[model] ?? MODEL_PRICES["gpt-4.1-mini"];
  return Number((inputTokens * price.input + outputTokens * price.output).toFixed(6));
}
