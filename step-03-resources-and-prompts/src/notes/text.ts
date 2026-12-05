// Squeezes line breaks and runs of spaces out of a short field (a title or a customer
// name) before it goes into text the model reads, so the value can't add lines that look
// like part of the surrounding frame, for example a fake "Kind:" line or a new instruction.
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
