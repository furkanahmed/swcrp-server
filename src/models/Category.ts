import { Schema } from "mongoose";
import { registerModel } from "./register";

export interface ICategory {
  name: string;
  description: string;
  image: string;
  examples: string[];
  pricePerKg: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const categorySchema = new Schema<ICategory>(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    image: { type: String, required: true },
    examples: { type: [String], default: [] },
    pricePerKg: { type: Number, required: true, min: 0 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const Category = registerModel<ICategory>("Category", categorySchema);
