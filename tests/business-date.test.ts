import { describe, expect, test } from "vitest";

import { indiaBusinessDate } from "@/lib/rdash/format";

describe("India business dates", () => {
  test("rolls over at India midnight instead of UTC midnight", () => {
    expect(indiaBusinessDate("2026-12-18T18:29:00.000Z")).toBe("2026-12-18");
    expect(indiaBusinessDate("2026-12-18T19:00:00.000Z")).toBe("2026-12-19");
  });
});
