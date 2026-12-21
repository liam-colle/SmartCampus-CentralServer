import { describe, expect, it } from "vitest";
import { ACCESS_RULES_PURPOSE, signDocument, verifyDocument } from "./documentSignature.js";
import { generateIdentity } from "./keys.js";

const server = generateIdentity();
const text = '{"cards":[]}';
const signature = signDocument(ACCESS_RULES_PURPOSE, text, server.privateKey);

describe("document signature", () => {
  it("accepts the document as signed", () => {
    expect(verifyDocument(ACCESS_RULES_PURPOSE, text, signature, server.publicKey)).toBe(true);
  });

  it("refuses a changed document, another purpose, another key and garbage", () => {
    expect(verifyDocument(ACCESS_RULES_PURPOSE, `${text} `, signature, server.publicKey)).toBe(false);
    expect(verifyDocument("something-else", text, signature, server.publicKey)).toBe(false);
    expect(verifyDocument(ACCESS_RULES_PURPOSE, text, signature, generateIdentity().publicKey)).toBe(false);
    expect(verifyDocument(ACCESS_RULES_PURPOSE, text, "not base64 !!", server.publicKey)).toBe(false);
  });
});
