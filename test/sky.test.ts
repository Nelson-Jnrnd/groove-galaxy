/** Which family of styles a genre or any other tag belongs to. */
import test from "node:test";
import assert from "node:assert/strict";
import { familyColor, familyOf, MORE, SKY } from "../src/lib/sky.ts";

test("a family and every genre it offers belong to it", () => {
  for (const { name, genres } of SKY) {
    for (const style of [name, ...genres]) assert.equal(familyOf(style), name, style);
  }
});

test("a style nobody listed goes by the words in it", () => {
  assert.equal(familyOf("melodic death metal"), "metal & punk");
  assert.equal(familyOf("deep house"), "electronic");
  assert.equal(familyOf("garage rock"), "rock");
  assert.equal(familyOf("dance-pop"), "pop");
  assert.equal(familyOf("east coast hip hop"), "hip hop");
});

test("what no family claims stays apart, in no family's colour", () => {
  assert.equal(familyOf(undefined), MORE);
  assert.equal(familyOf("spoken word"), MORE);
  assert.ok(!SKY.some((f) => f.color === familyColor(MORE)));
});
