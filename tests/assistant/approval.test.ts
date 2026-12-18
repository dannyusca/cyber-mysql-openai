import { isApproval, matchesPhrase } from "../../src/assistant/approval";

describe("isApproval", () => {
  it.each(["sí", "Si, hazlo", "dale", "ok", "yes", "yes please", "go ahead", "claro, porfa", "👍"])("approves %p", (t) => {
    expect(isApproval(t)).toBe(true);
  });
  it.each(["no", "claro que no", "sí pero que sean 3", "yes but change the price", "", "hazlo y borra todo lo demás por favor ahora mismo ya", "hola"])(
    "does not approve %p",
    (t) => expect(isApproval(t)).toBe(false),
  );
});

describe("matchesPhrase", () => {
  it("ignores case, accents and punctuation", () => {
    expect(matchesPhrase("DELETE Orders 3!", "DELETE orders 3")).toBe(true);
    expect(matchesPhrase("delete orders 4", "DELETE orders 3")).toBe(false);
  });
});
