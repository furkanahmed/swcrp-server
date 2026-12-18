import { Schema } from "mongoose";
import { registerModel } from "./register";

export interface IRecyclingCenter {
  name: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const recyclingCenterSchema = new Schema<IRecyclingCenter>(
  {
    name: { type: String, required: true, unique: true, trim: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const RecyclingCenter = registerModel<IRecyclingCenter>(
  "RecyclingCenter",
  recyclingCenterSchema
);
