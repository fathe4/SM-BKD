import { NextFunction, Request, Response } from "express";
import { logger } from "../utils/logger";

export class AppError extends Error {
  statusCode: number;
  status: string;
  isOperational: boolean;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith("4") ? "fail" : "error";
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

export class ExpectedError extends AppError {
  isExpected = true;
  constructor(message: string, statusCode: number = 400) {
    super(message, statusCode);
  }
}

/** Express only treats this as an error handler because it takes four arguments. */
export const errorHandler = (err: any, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  const statusCode: number = err.statusCode || err.status || 500;
  if (statusCode >= 500) logger.error(`${req.method} ${req.path}: ${err.stack || err.message}`);
  res.status(statusCode).json({
    status: statusCode >= 500 ? "error" : "fail",
    message: statusCode >= 500 ? "Something went wrong" : err.message,
  });
};
