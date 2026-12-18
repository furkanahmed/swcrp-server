import { Schema } from "mongoose";
import { registerModel } from "./register";

export interface IArea {
  name: string;
  city: string;
  description: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const areaSchema = new Schema<IArea>(
  {
    name: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const Area = registerModel<IArea>("Area", areaSchema);
