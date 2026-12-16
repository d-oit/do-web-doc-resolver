/**
 * Truncate text to at most maxChars Unicode code points.
 *
 * Counts code points, not UTF-16 code units, so an emoji is never split into a
 * lone surrogate when a limit falls in the middle of it.
 */
export function truncateChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;

  let count = 0;
  let index = 0;
  for (const char of text) {
    if (count === maxChars) return text.slice(0, index);
    count++;
    index += char.length;
  }
  return text;
}
