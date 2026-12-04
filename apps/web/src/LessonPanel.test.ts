import { describe, expect, it } from "vitest";
import { panelLayout } from "./LessonPanel.tsx";

describe("the lesson's panel (D88)", () => {
  it("keeps the sidebar while the lesson has its whole column beside it and the panel", () => {
    expect(panelLayout(1734, 420)).toEqual({ width: 420, hideSidebar: false });
    expect(panelLayout(1592, 420)).toEqual({ width: 420, hideSidebar: false });
  });

  it("lets the sidebar give way when the lesson would lose width to it", () => {
    // One pixel narrower the lesson is still 760 px wide, now without the sidebar: no step in its width.
    expect(panelLayout(1591, 420)).toEqual({ width: 420, hideSidebar: true });
    expect(panelLayout(1280, 420)).toEqual({ width: 420, hideSidebar: true });
    // The app's own window: the lesson keeps 516 px beside a 420 px panel.
    expect(panelLayout(1100, 420)).toEqual({ width: 420, hideSidebar: true });
  });

  it("never drags wider than leaves the lesson a column, nor narrower than the panel can be read", () => {
    expect(panelLayout(1100, 900).width).toBe(1100 - 76 - 88 - 440);
    expect(panelLayout(1734, 100).width).toBe(320);
    expect(panelLayout(700, 420).width).toBe(320);
  });

  it("leaves the sidebar alone where the panel sits over the lesson", () => {
    expect(panelLayout(800, 420).hideSidebar).toBe(false);
  });

  it("is within reach of the sizes the app's window can take", () => {
    // Where the panel would sit over the page, a page doesn't open with it showing (SpaceRoom asks `panelFitsBesideSidebar`).
    expect(panelLayout(720, 420)).toEqual({ width: 320, hideSidebar: false });
    expect(panelLayout(899, 420).hideSidebar).toBe(false);
    expect(panelLayout(900, 420).hideSidebar).toBe(true);
  });
});
