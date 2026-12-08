import test from "node:test";
import assert from "node:assert/strict";
import { mediaTime, mediaPercent, parseLrc } from "../src/media.js";

test("mediaTime formats 0, one minute, and over an hour", () => {
  assert.equal(mediaTime(0), "0:00");
  assert.equal(mediaTime(61000), "1:01");
  assert.equal(mediaTime(3661000), "1:01:01");
});

test("mediaPercent clamps to 0-100", () => {
  assert.equal(mediaPercent(30000, 120000), 25);
  assert.equal(mediaPercent(0, 0), 0);
  assert.equal(mediaPercent(200000, 100000), 100);
});

test("parseLrc reads two timed lines and applies [offset:]", () => {
  const lines = parseLrc("[offset:500]\n[00:01.00]Satu\n[00:02.50]Dua\n[ar:Artis]");
  assert.deepEqual(lines, [
    { timeMs: 500, text: "Satu" },
    { timeMs: 2000, text: "Dua" },
  ]);
});
