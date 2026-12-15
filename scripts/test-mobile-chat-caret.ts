import assert from "node:assert/strict";
import { chatCaretOffset } from "../apps/web/src/app/m/messages/chat-caret";

function tap(text: string, rows: number[][], x: number, y: number, scrollTop = 0) {
  // Each row lists the UTF-16 offsets of its measured graphemes, 10px wide, 22px line height.
  const top = 100 - scrollTop;
  return chatCaretOffset(text, x, y, top, 22, (start, end) => {
    const row = rows.findIndex(offsets => offsets.includes(start));
    assert.ok(row >= 0, "never measure inside a grapheme");
    const col = rows[row].indexOf(start);
    const next = rows.flat().find(offset => offset > start) ?? text.length;
    const newline = text.indexOf("\n", start);
    assert.equal(end, newline < 0 ? next : Math.min(next, newline));
    const left = 20 + col * 10;
    return { left, right: left + 10, top: top + row * 22 + 2, bottom: top + row * 22 + 20 };
  });
}

assert.equal(tap("abcdefghijklmnopqrstuvwxyz", [Array.from({ length: 26 }, (_, i) => i)], 119, 110), 10);
assert.equal(tap("abc", [[0, 1, 2]], 1, 110), 0);
const wrapped = [[0, 1, 2], [3, 4]];
assert.equal(tap("abc中文", wrapped, 30, 129), 4);
assert.equal(tap("abc中文", wrapped, 90, 110), 3);
assert.equal(tap("abc中文", wrapped, 22, 150), 5);
assert.equal(tap("abc中文", wrapped, 30, 107, 22), 4);
const lines = [[0, 1], [], [4]];
assert.equal(tap("ab\n\nc", lines, 100, 110), 2);
assert.equal(tap("ab\n\nc", lines, 55, 134), 3);
assert.equal(tap("ab\n", [[0, 1]], 20, 132), 3);
assert.equal(tap("กิ้ขุ", [[0, 3]], 29, 110), 3);
assert.equal(tap("กิ้ขุ", [[0, 3]], 39, 110), 5);
assert.equal(tap("A👩🏽\u200d💻中", [[0, 1, 8]], 39, 110), 8);
console.log("12 draft caret checks passed");
