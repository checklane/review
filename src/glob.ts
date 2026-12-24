// Path patterns, meaning what they mean in .checklane/review.yml: `*` is
// anything within a folder, `**` any number of folders, `?` one character. A
// pattern without any of them is a file, or a folder and what is in it.

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function glob(pattern: string): RegExp {
  const trimmed = pattern.trim().replace(/^\.\//, "");
  if (!/[*?]/.test(trimmed)) return new RegExp(`^${escape(trimmed.replace(/\/$/, ""))}(/.*)?$`);

  let expression = "^";
  for (let index = 0; index < trimmed.length; index++) {
    const character = trimmed[index]!;
    if (character === "*" && trimmed[index + 1] === "*") {
      index++;
      // "**/" is any number of folders, none included.
      if (trimmed[index + 1] === "/") {
        index++;
        expression += "(.*/)?";
      } else {
        expression += ".*";
      }
    } else if (character === "*") {
      expression += "[^/]*";
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += escape(character);
    }
  }

  return new RegExp(`${expression}$`);
}

export function matchAny(patterns: string[], path: string): boolean {
  return patterns.some((pattern) => glob(pattern).test(path.replace(/^\.\//, "")));
}
