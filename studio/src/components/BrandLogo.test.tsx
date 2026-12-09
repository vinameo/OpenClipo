// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BrandLogo } from "./BrandLogo";

describe("BrandLogo", () => {
  afterEach(cleanup);

  it("renders a single decorative img with empty alt, aria-hidden, and forwarded className", () => {
    const { container } = render(<BrandLogo className="size-5" />);
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(1);

    const img = imgs[0];
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("aria-hidden")).toBe("true");
    expect(img.getAttribute("draggable")).toBe("false");
    expect(img.className).toContain("select-none");
    expect(img.className).toContain("size-5");
    expect(img.getAttribute("src")).toBeTruthy();
  });
});
