import assert from "node:assert/strict";
import { test } from "node:test";
import { buildUltimateBtVibrationPreviewRequest } from "./ultimate-bt.js";
test("vibration preview encodes captured receiver packets and explicit stop", () => {
  for (const [left, right] of [[255,0],[0,255],[0,0],[153,0]]) {
    const expected = new Uint8Array(64);
    expected.set([0x81,0x11,4,8,0,0xe8,3,left,right]);
    assert.deepEqual(buildUltimateBtVibrationPreviewRequest(left,right),expected);
  }
  for (const bad of [-1,256,1.5,NaN]) {
    assert.throws(()=>buildUltimateBtVibrationPreviewRequest(bad,0),RangeError);
    assert.throws(()=>buildUltimateBtVibrationPreviewRequest(0,bad),RangeError);
  }
});
