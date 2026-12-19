import { Schema, Types } from "mongoose";
import { ROLES, ROLE_VALUES, type Role } from "../constants";
import { registerModel } from "./register";

export interface IUser {
  // Better Auth's MongoDB adapter stores user ids as ObjectId values.
  _id: Types.ObjectId;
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
    _id: { type: Schema.Types.ObjectId, auto: true },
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
