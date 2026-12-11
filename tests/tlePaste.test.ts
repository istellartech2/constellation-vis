import { expect, it } from "bun:test";
import { pastedTlePair } from "../src/lib/tlePaste";

it("splits one TLE pair without collapsing fixed-width whitespace", () => {
  const line1 = "1 25544U 98067A   25140.43166667";
  const line2 = "2 25544  51.6444  22.7332";
  expect(pastedTlePair(`${line1}\r\n${line2}\r\n`)).toEqual({ line1, line2 });
  for (const text of [line1, `${line2}\n${line1}`, `${line1}\n${line2}\n${line1}\n${line2}`]) {
    expect(pastedTlePair(text)).toBeNull();
  }
});
