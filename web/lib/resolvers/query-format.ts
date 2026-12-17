const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

function decodeHtmlEntity(entity: string): string | null {
  if (entity.startsWith("#")) {
    const hex = entity.startsWith("#x") || entity.startsWith("#X");
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return null;
    return String.fromCodePoint(code);
  }
  return HTML_ENTITIES[entity.toLowerCase()] ?? null;
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    return decodeHtmlEntity(entity) ?? match;
  });
}

function stripTags(text: string): string {
  let out = "";
  let inTag = false;
  for (const ch of text) {
    if (inTag) {
      if (ch === ">") inTag = false;
    } else if (ch === "<") {
      inTag = true;
    } else if (ch !== ">") {
      out += ch;
    }
  }
  return out;
}

function stripHtml(text: string): string {
  // Decode once, then drop all markup, including nested or malformed tags.
  const decoded = decodeHtmlEntities(text);
  return stripTags(decoded).replace(/\s+/g, " ").trim();
}

export function formatSearchResults(
  results: Array<{
    title?: string | undefined;
    url?: string | undefined;
    snippet?: string | undefined;
  }>
): string {
  return results
    .map((r) => {
      const title = (r.title || "").trim();
      const snippet = stripHtml(r.snippet || "");
      if (!title || !snippet) return "";
      return r.url
        ? `## ${title}\n\n${snippet}\n\n[${r.url}](${r.url})`
        : `## ${title}\n\n${snippet}`;
    })
    .filter(Boolean)
    .join("\n\n---\n\n");
}
