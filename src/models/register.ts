import mongoose, { type Model, type Schema } from "mongoose";

// Avoids OverwriteModelError when tsx watch reloads a model file.
export function registerModel<T>(name: string, schema: Schema<T>): Model<T> {
  const existing = mongoose.models[name] as Model<T> | undefined;
  return existing ?? mongoose.model<T>(name, schema);
}
