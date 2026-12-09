// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Badge } from "./badge";
import { Button } from "./button";

afterEach(cleanup);

describe("UI component defaults", () => {
  it("renders Button with secondary variant by default", () => {
    render(<Button>Lưu</Button>);
    const btn = screen.getByRole("button", { name: "Lưu" });
    expect(btn.className).toContain("bg-secondary");
    expect(btn.className).not.toContain("bg-primary");
  });

  it("renders Badge with soft variant (muted-foreground) by default", () => {
    render(<Badge>Cloud API</Badge>);
    const badge = screen.getByText("Cloud API");
    expect(badge.className).toContain("text-muted-foreground");
    expect(badge.className).toContain("bg-secondary");
  });
});
