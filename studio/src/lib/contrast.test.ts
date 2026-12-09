/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, oklchToSrgb, type SrgbColor } from "./contrast";

function parseThemeBlock(css: string, selector: ":root" | ".dark"): Record<string, SrgbColor> {
  const escaped = selector.replace(".", "\\.");
  const blockMatch = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, "m"));
  if (!blockMatch) {
    throw new Error(`Missing ${selector} block in src/index.css`);
  }

  const rawVars = new Map<string, string>();
  const varRe = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const m of blockMatch[1].matchAll(varRe)) {
    rawVars.set(m[1], m[2].trim());
  }

  const resolveColor = (name: string, depth = 0): SrgbColor => {
    if (depth > 5) throw new Error(`Circular var reference for --${name}`);
    const val = rawVars.get(name);
    if (!val) throw new Error(`Missing token --${name} in ${selector}`);
    const varRef = val.match(/^var\(--([a-z0-9-]+)\)$/i);
    if (varRef) return resolveColor(varRef[1], depth + 1);
    const oklch = val.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/i);
    if (!oklch) throw new Error(`Unsupported value for --${name} in ${selector}: ${val}`);
    return oklchToSrgb(Number(oklch[1]), Number(oklch[2]), Number(oklch[3]));
  };

  const colors: Record<string, SrgbColor> = {};
  for (const key of rawVars.keys()) {
    if (key === "radius" || key === "color-scheme") continue;
    const val = rawVars.get(key)!;
    if (val.startsWith("oklch(") || val.startsWith("var(--")) {
      colors[key] = resolveColor(key);
    }
  }
  return colors;
}

const REQUIRED_PAIRS: Array<[string, string]> = [
  ["foreground", "background"],
  ["foreground", "card"],
  ["foreground", "secondary"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "secondary"],
  ["primary-foreground", "primary"],
  ["primary", "card"],
  ["destructive", "card"],
  ["success", "card"],
  ["warning", "card"],
];

describe("contrast utilities", () => {
  it("returns 21:1 for white vs black and 1:1 for identical colors", () => {
    const white = oklchToSrgb(1, 0, 0);
    const black = oklchToSrgb(0, 0, 0);
    expect(contrastRatio(white, black)).toBeCloseTo(21, 2);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
    expect(contrastRatio(black, black)).toBeCloseTo(1, 5);
    const blue = oklchToSrgb(0.52, 0.2, 265);
    expect(contrastRatio(blue, blue)).toBeCloseTo(1, 5);
  });
});

describe("design token WCAG contrast (>= 4.5:1)", () => {
  const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");

  for (const [themeName, selector] of [
    ["light (:root)", ":root"],
    ["dark (.dark)", ".dark"],
  ] as const) {
    it(`meets >= 4.5:1 for all required pairs in ${themeName}`, () => {
      const tokens = parseThemeBlock(css, selector);
      for (const [fg, bg] of REQUIRED_PAIRS) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        expect(ratio, `${themeName}: ${fg} on ${bg} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
