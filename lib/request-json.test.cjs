// ชุดทดสอบนี้ตรวจการทำงานของ lib/request-json.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const test = require("node:test");
const { readJsonBody } = require("./request-json.ts");

// เตรียม helper request เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
const request = (body, headers = { "content-type": "application/json" }) =>
  new Request("http://localhost", { method: "POST", body, headers });

test("reads JSON and counts UTF-8 bytes", async () => {
  const body = '{"name":"ไทย"}';
  assert.deepEqual(await readJsonBody(request(body), Buffer.byteLength(body)), { name: "ไทย" });
  await assert.rejects(readJsonBody(request(body), body.length), { status: 413 });
});

test("rejects malformed JSON, unsupported content types and oversized declarations", async () => {
  await assert.rejects(readJsonBody(request("{"), 50), { status: 400 });
  await assert.rejects(readJsonBody(request("{}", { "content-type": "text/plain" }), 50), { status: 415 });
  await assert.rejects(readJsonBody(request("{}", { "content-type": "application/json", "content-length": "99" }), 50), { status: 413 });
});
