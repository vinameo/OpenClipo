/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = resolve(__dirname, "..");
const VI_CHAR_RE = /[àáâãèéêìíòóôõùúýăđĩũơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;

const ALLOWED_RELATIVE_PATHS = new Set([
  "i18n/locales/vi.ts",
  "features/workflow/prompts.ts",
]);

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("no hardcoded Vietnamese strings in src/", () => {
  it("has no Vietnamese characters outside allowed translation/prompt/test files", () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(SRC_ROOT)) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, "/");
      if (ALLOWED_RELATIVE_PATHS.has(rel) || /\.test\.tsx?$/.test(rel)) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (VI_CHAR_RE.test(line)) {
          violations.push(`src/${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations, `Hardcoded Vietnamese detected:\n${violations.join("\n")}`).toEqual([]);
  });
});
