import { deviceTypeSpec, hasCapability, type DeviceType } from "@smartcampus/protocol";
import { registry } from "../gateway/registry.js";
import { BuildingModel } from "../models/building.js";
import { DeviceModel } from "../models/device.js";
import { EmergencyModel } from "../models/emergency.js";
import { RoomModel } from "../models/room.js";
import { RoomStatusModel } from "../models/roomStatus.js";

/**
 * Everything ctOS reads of the campus, in one document: the buildings and rooms, each device with what it reports, and the
 * emergencies in force. ctOS asks for it on a timer; the campus never calls out to ctOS, so no inbound port is needed at ctOS
 * and nothing here has to know where ctOS is.
 */
export async function ctosState() {
  const [buildings, rooms, devices, emergencies, statuses] = await Promise.all([
    BuildingModel.find().sort({ code: 1 }),
    RoomModel.find().sort({ code: 1 }),
    DeviceModel.find({ status: "active" }).sort({ name: 1 }),
    EmergencyModel.find({ status: "active" }).sort({ createdAt: -1 }),
    RoomStatusModel.find().sort({ key: 1 }),
  ]);
  const buildingOfRoom = new Map(rooms.map((room) => [String(room._id), String(room.building)]));
  return {
    generatedAt: Date.now(),
    buildings: buildings.map((building) => ({ id: String(building._id), code: building.code, name: building.name, address: building.address ?? "" })),
    rooms: rooms.map((room) => ({
      id: String(room._id),
      buildingId: String(room.building),
      code: room.code,
      name: room.name ?? "",
      floor: room.floor,
      type: room.type,
      status: room.status ?? "free",
    })),
    roomStatuses: statuses.map((status) => ({ key: status.key, label: status.label })),
    devices: devices.map((device) => {
      const spec = deviceTypeSpec(device.type as DeviceType);
      const desired = (device.desired ?? {}) as { ctosScreen?: { screenId?: string; tab?: string; kind?: string } | null };
      return {
        id: device.deviceId,
        type: device.type,
        typeLabel: spec.label,
        capabilities: [...spec.capabilities],
        name: device.name,
        mode: device.mode,
        groups: device.groups,
        roomId: device.room ? String(device.room) : null,
        buildingId: device.room ? (buildingOfRoom.get(String(device.room)) ?? null) : null,
        online: registry.isOnline(device.deviceId),
        lastSeenAt: device.lastSeenAt?.getTime() ?? null,
        reported: device.reported ?? {},
        telemetry: device.telemetry ?? {},
        canShowScreens: hasCapability(device.type, "display"),
        ctosScreen: desired.ctosScreen ? { screenId: desired.ctosScreen.screenId, tab: desired.ctosScreen.tab, kind: desired.ctosScreen.kind } : null,
        emergency: Boolean((device.desired as { emergency?: unknown } | undefined)?.emergency),
      };
    }),
    emergencies: emergencies.map((emergency) => ({
      id: emergency.emergencyId,
      kind: emergency.kind,
      title: emergency.title,
      testMode: emergency.testMode,
      startedBy: emergency.startedByName,
      startedAt: emergency.createdAt.getTime(),
      deviceCount: emergency.deviceIds.length,
    })),
  };
}
