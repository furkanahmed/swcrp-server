import { randomUUID } from "node:crypto";
import { Schema } from "mongoose";
import { ROLES, ROLE_VALUES, type Role } from "../constants";
import { registerModel } from "./register";

export interface IUser {
  // Better Auth stores string ids, so we keep _id as a string here too.
  _id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string;
  phone?: string;
  role: Role;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    _id: { type: String, default: () => randomUUID() },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    emailVerified: { type: Boolean, default: false },
    image: { type: String },
    phone: { type: String },
    role: { type: String, enum: ROLE_VALUES, default: ROLES.CUSTOMER },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, collection: "user" }
);

export const User = registerModel<IUser>("User", userSchema);
