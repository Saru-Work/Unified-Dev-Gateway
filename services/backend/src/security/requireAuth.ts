import type { NextFunction, Request, Response } from "express";
import type { UserTokenService } from "./UserTokenService";
import { AppError } from "../errors/AppError";

/** Tells whether a sign-in is still live; RefreshTokenService implements it. */
export interface SessionCheck {
  isActive(sessionId: string, userId: string): Promise<boolean>;
}

/**
 * Verifies the OpenGate bearer token and stores the user id in
 * res.locals.userId (and its sign-in, when it has one, in res.locals.sessionId).
 * A token whose sign-in has ended (signed out, revoked after a password change
 * or a stolen refresh token, or expired) is rejected at once, rather than
 * working until the token itself expires.
 */
export function requireAuth(tokens: UserTokenService, sessions: SessionCheck) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.get("authorization");
    const match = header?.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1]) {
      throw new AppError(401, "Missing bearer token");
    }
    let verified;
    try {
      verified = await tokens.verify(match[1]);
    } catch {
      throw new AppError(401, "Invalid or expired token");
    }
    const { userId, sessionId } = verified;
    // Outside the try: a database error is a 500, not a reason to sign out.
    if (sessionId && !(await sessions.isActive(sessionId, userId))) {
      throw new AppError(401, "Session has ended. Sign in again.");
    }
    res.locals.userId = userId;
    res.locals.sessionId = sessionId;
    next();
  };
}
