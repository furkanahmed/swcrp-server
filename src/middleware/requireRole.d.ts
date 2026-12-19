import type { RequestHandler } from "express";
import type { Role } from "../constants";

export function requireRole(...roles: Role[]): RequestHandler;
