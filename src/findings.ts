export interface Finding {
  severity: "must_fix" | "minor";
  path: string;
  line: number;
  start_line?: number;
  title: string;
  body: string;
  suggestion?: string;
}

export const MOST_SHOWN = 5;

// Must fix first, in the order the model reported them.
export function shown(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => Number(a.severity === "minor") - Number(b.severity === "minor")).slice(0, MOST_SHOWN);
}
