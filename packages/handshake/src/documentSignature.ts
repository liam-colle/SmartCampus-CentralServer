import { sign, verify } from "node:crypto";
import { loadPrivateKey, loadPublicKey } from "./keys.js";

/**
 * Signature of a document the server hands to a device to keep, such as the access rules of a door. The channel already
 * protects it in transit; the signature protects it at rest, so a file edited on the device's disk is refused.
 */
const DOCUMENT_CONTEXT = "smartcampus/v1/document\0";

/** `purpose` separates uses: a document signed for one is never accepted as another. */
const signedBytes = (purpose: string, document: string) => Buffer.from(`${DOCUMENT_CONTEXT}${purpose}\0${document}`, "utf8");

export function signDocument(purpose: string, document: string, privateKey: string): string {
  return sign("sha256", signedBytes(purpose, document), loadPrivateKey(privateKey)).toString("base64");
}

export function verifyDocument(purpose: string, document: string, signature: string, publicKey: string): boolean {
  try {
    return verify("sha256", signedBytes(purpose, document), loadPublicKey(publicKey), Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

export const ACCESS_RULES_PURPOSE = "access-rules";
