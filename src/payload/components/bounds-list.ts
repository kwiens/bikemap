/**
 * The text form of a list of bounding boxes: one `[west, south, east, north]`
 * per line. Kept free of Payload imports so it can be tested on its own.
 */

/** One box per line; brackets optional. Blank text means no boxes. */
export function parseBoundsList(text: string): unknown[] | null {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  return lines.map((line) => {
    const parts = line.replace(/^\[|\],?$/g, '').split(',');
    const numbers = parts.map((part) => Number(part.trim()));
    return parts.length === 4 &&
      parts.every((part) => part.trim() !== '') &&
      numbers.every(Number.isFinite)
      ? numbers
      : line;
  });
}

export function formatBoundsList(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .map((box) => (Array.isArray(box) ? `[${box.join(', ')}]` : String(box)))
    .join('\n');
}
