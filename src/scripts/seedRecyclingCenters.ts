import "dotenv/config";
import { connectDB, disconnectDB } from "../config/db";
import { RecyclingCenter } from "../models/RecyclingCenter";

const centers = [
  { name: "GreenCycle Recycling Hub", active: true },
  { name: "City Eco Recovery Center", active: true },
  { name: "Riverside Materials Facility", active: true },
  { name: "Northside Sorting Yard", active: false },
];

async function main(): Promise<void> {
  try {
    await connectDB();
    for (const center of centers) {
      await RecyclingCenter.updateOne(
        { name: center.name },
        { $setOnInsert: { name: center.name, active: center.active } },
        { upsert: true }
      );
    }
    console.log(`Recycling centers seeded: ${centers.length}`);
  } catch (error) {
    console.error("Recycling center seed failed:", error);
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
}

void main();
