/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "./version";

describe("APP_VERSION", () => {
  it("matches package.json and src-tauri/tauri.conf.json versions", () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, "../../package.json"), "utf8")) as {
      version: string;
    };
    const tauriConf = JSON.parse(
      readFileSync(resolve(__dirname, "../../src-tauri/tauri.conf.json"), "utf8"),
    ) as { version: string };

    expect(APP_VERSION).toBe(pkg.version);
    expect(APP_VERSION).toBe(tauriConf.version);
  });
});
