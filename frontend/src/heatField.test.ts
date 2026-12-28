import { expect, test } from "vitest";
import { buildColorTable, scoreAt } from "./heatField";
import { LEVELS } from "./risk";

const series = { wind: [0, 2, 4], rain: [1, 1, 1], snow: [0, 0, 0] };

test("scores blend between hours and overall risk is the worst hazard", () => {
  expect(scoreAt(series, "wind", 0.5)).toBe(1);
  expect(scoreAt(series, "risk", 0)).toBe(1);
  expect(scoreAt(series, "risk", 1.5)).toBe(3);
  expect(scoreAt(series, "wind", 2)).toBe(4); // The last hour must not read past the end.
});

test("each level shows its legend colour in the middle of its band", () => {
  const table = buildColorTable();
  LEVELS.forEach(({ color }, level) => {
    const at = (level + 0.5) * 50 * 3;
    const hex = "#" + [...table.slice(at, at + 3)].map((c) => c.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe(color);
  });
});
