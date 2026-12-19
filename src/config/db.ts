import mongoose from "mongoose";

let connectionPromise: Promise<void> | null = null;

export async function connectDB(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not set");
  }

  if (mongoose.connection.readyState === 1) return;
  if (mongoose.connection.readyState !== 2) connectionPromise = null;

  if (!connectionPromise) {
    connectionPromise = mongoose
      .connect(uri)
      .then(() => undefined)
      .catch((error: unknown) => {
        connectionPromise = null;
        throw error;
      });
  }

  await connectionPromise;
}

export async function disconnectDB(): Promise<void> {
  await mongoose.disconnect();
  connectionPromise = null;
}
