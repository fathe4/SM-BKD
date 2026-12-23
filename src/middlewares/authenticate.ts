/* eslint-disable @typescript-eslint/no-namespace */
import { Request, Response, NextFunction } from "express";
import { UserService } from "../services/userService";
import { User, UserRole } from "../types/models";
import { verify } from "../v2/core";

// Extend Express Request interface to include user property
declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

/**
 * Authentication middleware
 * Verifies JWT token and attaches user to request object
 */
export const authenticate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = await verify(req.headers.authorization?.replace(/^Bearer /, ""));
    const user = await UserService.findUserById(id);
    if (!user) return res.status(401).json({ status: "fail", message: "Please log in again" });
    req.user = user;
    next();
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ status: "fail", message: "Not authenticated. Please log in" });
    next(error);
  }
};

/**
 * Authorization middleware
 * Restricts access to specific roles
 */
export const authorize = (...roles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        status: "fail",
        message: "Not authenticated. Please log in",
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        status: "fail",
        message: "You do not have permission to perform this action",
      });
    }

    next();
  };
};
