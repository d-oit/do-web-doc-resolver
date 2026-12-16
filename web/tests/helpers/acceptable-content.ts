/** Build provider content that is long enough, linked and on-topic for quality checks. */
export function acceptableContent(phrase: string, query = "", minLength = 0): string {
  const topic = query.trim() || "documentation";
  const lines: string[] = [];
  let index = 1;
  while (true) {
    const candidate = `# ${phrase}\n\n${lines.join("\n")}\n\n[Reference](https://example.com/docs)\n`;
    if (candidate.length >= 500 && candidate.length >= minLength) return candidate;
    lines.push(`${phrase} guidance ${index} for ${topic}.`);
    index += 1;
  }
}
