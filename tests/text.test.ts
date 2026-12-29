import assert from "node:assert/strict";
import { test } from "node:test";
import { text } from "../src/lib/text";

test("text keeps any language and line breaks, and refuses what the database cannot store", () => {
  assert.equal(text(40).parse("  آرڈر 1049 😡\nline two "), "آرڈر 1049 😡\nline two");
  for (const bad of ["a\0b", "\0", "x".repeat(41), 5]) assert.equal(text(40).safeParse(bad).success, false);
});
