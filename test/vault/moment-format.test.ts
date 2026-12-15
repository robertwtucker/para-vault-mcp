import { describe, it, expect } from "vitest";
import { format } from "date-fns";
import { translateMomentFormat } from "../../src/vault/moment-format.js";

describe("translateMomentFormat", () => {
  it("translates the Obsidian default YYYY-MM-DD", () => {
    expect(translateMomentFormat("YYYY-MM-DD")).toEqual({ ok: true, format: "yyyy-MM-dd" });
  });

  it("translates nested folder formats that include /", () => {
    expect(translateMomentFormat("YYYY/MM/DD")).toEqual({ ok: true, format: "yyyy/MM/dd" });
    const date = new Date(2026, 4, 10);
    const translated = translateMomentFormat("YYYY/MMMM/YYYY-MMM-DD");
    expect(translated.ok).toBe(true);
    if (translated.ok) {
      expect(format(date, translated.format)).toBe("2026/May/2026-May-10");
    }
  });

  it("translates weekday and time tokens used in templates", () => {
    expect(translateMomentFormat("dddd")).toEqual({ ok: true, format: "EEEE" });
    expect(translateMomentFormat("HH:mm")).toEqual({ ok: true, format: "HH:mm" });
  });

  it("preserves bracket literals", () => {
    expect(translateMomentFormat("[Week] YYYY")).toEqual({ ok: true, format: "'Week' yyyy" });
  });

  it("rejects unsupported tokens with the token named", () => {
    expect(translateMomentFormat("YYYY-[W]ww")).toEqual({ ok: false, unsupported: "ww" });
    expect(translateMomentFormat("Do MMM YYYY")).toEqual({ ok: false, unsupported: "Do" });
  });
});
