import { describe, it, expect } from "vitest";
import { format } from "date-fns";
import { anchors, parseDay, stampText } from "../../scripts/stamp-demo-vault.js";

const T = parseDay("2027-01-06");
const A = anchors(T);

describe("stamp engine", () => {
  it("parses the day at local midnight", () => {
    expect([T.getFullYear(), T.getMonth(), T.getDate(), T.getHours()]).toEqual([2027, 0, 6, 0]);
  });

  it("rejects malformed days", () => {
    expect(() => parseDay("2027-1-6")).toThrow();
    expect(() => parseDay("2027-02-30")).toThrow();
  });

  it("anchors the last day on the latest weekday on or before today minus breakDays", () => {
    expect(format(A.lastDay, "yyyy-MM-dd")).toBe("2026-12-23");
    // T-14 is a Saturday
    expect(format(anchors(parseDay("2027-01-09")).lastDay, "yyyy-MM-dd")).toBe("2026-12-25");
  });

  it("stamps back and ahead tokens by weekdays", () => {
    expect(stampText("{{back:0}} {{back:2}} {{back:4}} {{ahead:0}} {{ahead:2}}", A)).toBe(
      "2026-12-23 2026-12-21 2026-12-17 2027-01-06 2027-01-08",
    );
  });

  it("stamps weekday names", () => {
    expect(stampText("{{back:2:dddd}} / {{ahead:0:dddd}}", A)).toBe("Monday / Wednesday");
  });

  it("leaves other placeholders alone", () => {
    const tpl = 'created: "{{date:YYYY-MM-DD}}"\n# {{date:YYYY-MM-DD}} — {{date:dddd}} {{title}}';
    expect(stampText(tpl, A)).toBe(tpl);
  });

  it("throws on a malformed token and names the file", () => {
    expect(() => stampText("{{back:x}}", A, "notes/a.md")).toThrow(/notes\/a\.md/);
    expect(() => stampText("{{ahead:1:MMMM}}", A, "b.md")).toThrow(/b\.md/);
  });
});
