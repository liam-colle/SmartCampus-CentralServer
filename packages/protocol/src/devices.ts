/**
 * The kinds of devices the campus knows, as data. Adding a kind is one entry here: enrollment, targeting, card reading and
 * supervision ask this registry what a kind can do instead of comparing type names.
 *
 * Why in code rather than in the database: a new kind of device needs firmware or an app that speaks the protocol, so it
 * arrives with a release anyway. What an administrator may tune per kind without a release (whether it may ask to join,
 * when it is reported offline) is stored by the server.
 */
export const DEVICE_CAPABILITIES = ["display", "audio", "access", "signals"] as const;
export type DeviceCapability = (typeof DEVICE_CAPABILITIES)[number];

export interface DeviceTypeSpec {
  label: string;
  description: string;
  capabilities: readonly DeviceCapability[];
  /** Who may approve a connection request of this kind. */
  approval: "managers" | "admins";
}

export const DEVICE_TYPE_REGISTRY = {
  door: {
    label: "Door unit",
    description: "Terminal next to a room door: shows the room, plays audio and can act as a card access point.",
    capabilities: ["display", "audio", "access"],
    approval: "managers",
  },
  display: {
    label: "Faculty screen",
    description: "Wall screen with the campus information board and audio.",
    capabilities: ["display", "audio"],
    approval: "managers",
  },
  access: {
    label: "Access unit",
    description: "Mini PC with a card reader that drives a door lock.",
    capabilities: ["access"],
    // It opens a physical door, so only an administrator may let one in.
    approval: "admins",
  },
} as const satisfies Record<string, DeviceTypeSpec>;

export type DeviceType = keyof typeof DEVICE_TYPE_REGISTRY;
export const DEVICE_TYPES = Object.keys(DEVICE_TYPE_REGISTRY) as [DeviceType, ...DeviceType[]];

export const deviceTypeSpec = (type: DeviceType): DeviceTypeSpec => DEVICE_TYPE_REGISTRY[type];

export const hasCapability = (type: string, capability: DeviceCapability): boolean =>
  DEVICE_TYPES.includes(type as DeviceType) && deviceTypeSpec(type as DeviceType).capabilities.includes(capability);

export const typesWith = (capability: DeviceCapability): DeviceType[] => DEVICE_TYPES.filter((type) => hasCapability(type, capability));
