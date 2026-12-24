// Which lines of the new file a patch shows: GitHub takes a line comment on
// those only. Each set is one hunk, as a comment on several lines stays in one.
export function hunks(patch: string | undefined): Set<number>[] {
  const result: Set<number>[] = [];
  let line = 0;
  for (const text of (patch ?? "").split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      line = Number(header[1]);
      result.push(new Set());
    } else if (text.startsWith("+") || text.startsWith(" ")) {
      result.at(-1)?.add(line);
      line++;
    }
  }

  return result;
}

// The patch with each line of the new file numbered, so a finding names it right.
export function numbered(patch: string): string {
  let line = 0;
  return patch
    .split("\n")
    .map((text) => {
      const header = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
      if (header) {
        line = Number(header[1]);
        return text;
      }
      if (text.startsWith("+") || text.startsWith(" ")) return `${String(line++).padStart(5)} ${text}`;
      return `      ${text}`;
    })
    .join("\n");
}
