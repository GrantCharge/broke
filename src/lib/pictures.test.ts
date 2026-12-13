// Run: node src/lib/pictures.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { briefError, claudeImageInput, jobImages, parseImages, pictureRefusal } from "./pictures.ts";

const jpeg = "data:image/jpeg;base64,aaaa";
const png = "data:image/png;base64,/9j/";
assert.deepEqual(parseImages([jpeg, png, "data:image/heic;base64,aaaa", "nope", 3]), [
  { mime: "image/jpeg", data: "aaaa" },
  { mime: "image/png", data: "/9j/" },
]);
assert.equal(parseImages(["data:image/jpeg;base64," + "a".repeat(2_000_004)]).length, 0);
assert.equal(parseImages([jpeg, jpeg, jpeg, jpeg, jpeg]).length, 4);
assert.equal(jobImages([{ mime: "image/gif", data: "aaaa" }, { mime: "text/plain", data: "aaaa" }]).length, 1);

const input = claudeImageInput("What is this?", [{ mime: "image/jpeg", data: "aaaa" }]);
assert.match(input, /"media_type":"image\/jpeg"/);
assert.doesNotMatch(input, /\/tmp|read_file/);

assert.match(pictureRefusal({ provider: "gemini", helper: false, helperSendsPictures: false }) ?? "", /Gemini can't look at pictures/);
assert.match(pictureRefusal({ provider: "commandcode", helper: false, helperSendsPictures: true }) ?? "", /Command Code can't look at pictures/);
assert.match(pictureRefusal({ provider: "claude", helper: true, helperSendsPictures: false }) ?? "", /connect script can't send pictures/);
assert.equal(pictureRefusal({ provider: "claude", helper: true, helperSendsPictures: true }), null);
assert.equal(pictureRefusal({ provider: "codex", helper: false, helperSendsPictures: false }), null);
assert.match(pictureRefusal({ provider: "codex", helper: true, helperSendsPictures: true }) ?? "", /can't look at pictures from broke/);

const secret = "a".repeat(80);
assert.doesNotMatch(briefError(new Error(`failed ${secret}`)), /a{40}/);
assert.match(briefError(new Error(`failed ${secret}`)), /\[redacted\]/);

const shared = readFileSync(new URL("./llm/shared.ts", import.meta.url), "utf8");
assert.match(shared, /\$\{FILE_NOTE\}/);
const connect = readFileSync(new URL("../../public/broke-connect.cjs", import.meta.url), "utf8");
assert.match(connect, /pictures:\s*true/);
assert.match(connect, /stream-json/);
assert.match(connect, /rmSync/);
for (const line of connect.split("\n")) {
  if (line.includes("console.log")) assert.doesNotMatch(line, /images|base64/);
}

console.log("pictures ok");
