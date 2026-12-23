import { isOnline } from "../../v2/realtime";

/** Each person has one room holding all their devices, so "their sockets" is simply that room. */
export const getUserSocketIds = (userId: string): string[] => (isOnline(userId) ? [`u:${userId}`] : []);
export const isUserOnline = isOnline;
