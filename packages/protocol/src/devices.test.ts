import { describe, expect, it } from "vitest";
import { DEVICE_CAPABILITIES, DEVICE_TYPES, deviceTypeSpec, hasCapability, typesWith } from "./devices.js";

describe("device type registry", () => {
  it("declares only known capabilities, and at least one per type", () => {
    for (const type of DEVICE_TYPES) {
      const { capabilities } = deviceTypeSpec(type);
      expect(capabilities.length).toBeGreaterThan(0);
      for (const capability of capabilities) expect(DEVICE_CAPABILITIES).toContain(capability);
    }
  });

  it("finds the types that can do something", () => {
    expect(typesWith("audio")).toEqual(["door", "display"]);
    expect(typesWith("access")).toEqual(["door", "access"]);
  });

  it("gives an unknown type no capability", () => {
    expect(hasCapability("toaster", "audio")).toBe(false);
  });
});
