const digitWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
export const spokenDigit = `(?:\\d|\\b(?:${digitWords.join("|")}|oh)\\b)`;
export const orderPrefix = "o[ .-]*r[ .-]*d";
const spokenOrderNumber = new RegExp(
  `\\b(?:(order)(?:\\s+(?:number|id))?[\\s:#]+(?:(?:is|to)\\s+)?(?:ORD[-\\s]*)?|${orderPrefix}[ .:#-]*)(${spokenDigit}(?:[ .-]*${spokenDigit}){3})(?!\\w|[ .-]*${spokenDigit})`,
  "gi",
);

export function normalizeOrderReferences(message: string) {
  return message.replace(spokenOrderNumber, (_, orderLabel: string | undefined, number: string) => {
    const digits = number.match(new RegExp(spokenDigit, "gi")) ?? [];
    return `${orderLabel ? "order " : ""}ORD-${digits.map((digit) => {
      if (/^\d$/.test(digit)) return digit;
      return digit.toLowerCase() === "oh" ? 0 : digitWords.indexOf(digit.toLowerCase());
    }).join("")}`;
  });
}
