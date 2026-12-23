// Usage: pnpm --filter @smartcampus/server rooms:purge --yes
// Deletes every room (and what depends on it, see domain/roomRemoval.ts). Buildings stay. Meant for starting the campus over from
// a portal: with no flag it only says what it would remove.
import mongoose from "mongoose";
import { config } from "../config.js";
import { removeRooms } from "../domain/roomRemoval.js";
import { RoomModel } from "../models/room.js";

await mongoose.connect(config.MONGO_URI);
try {
  const count = await RoomModel.countDocuments({});
  if (!process.argv.includes("--yes")) {
    console.log(`${count} rooms would be removed. Run again with --yes to do it.`);
  } else {
    console.log("Removed:", await removeRooms({}, null));
  }
} finally {
  await mongoose.disconnect();
}
