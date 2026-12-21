import { signDocument } from "@smartcampus/handshake";

/**
 * The server's identity key, for documents devices keep and verify later. Given by whoever starts the gateway, which owns
 * the key, so there is one place that loads it.
 */
let signingKey: string | undefined;

export function setDocumentSigningKey(privateKey: string): void {
  signingKey = privateKey;
}

export function signForDevices(purpose: string, document: string): string {
  if (!signingKey) throw new Error("no document signing key: the device gateway is not attached");
  return signDocument(purpose, document, signingKey);
}
