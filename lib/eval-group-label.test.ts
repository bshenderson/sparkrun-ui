import { describe, expect, it } from "vitest";
import { evalGroupLabel } from "./eval-group-label";

describe("evalGroupLabel", () => {
  it("maps tp2 to the both-Sparks group regardless of preferred host", () => {
    expect(evalGroupLabel({ surface: "tp2" })).toBe("Jabber1+Jabber2 - TP2");
    expect(evalGroupLabel({ surface: "tp2", preferred_host: "jabber1" })).toBe(
      "Jabber1+Jabber2 - TP2",
    );
  });

  it("pins tp1 to the jabber2 default when no preferred host is set", () => {
    expect(evalGroupLabel({ surface: "tp1" })).toBe("Jabber2 - TP1");
    expect(evalGroupLabel({ surface: "tp1", preferred_host: null })).toBe("Jabber2 - TP1");
  });

  it("routes a jabber1-preferred tp1 recipe to the Jabber1 group (GXTD-1091)", () => {
    expect(evalGroupLabel({ surface: "tp1", preferred_host: "jabber1" })).toBe("Jabber1 - TP1");
  });
});
