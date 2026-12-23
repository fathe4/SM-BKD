import { getServer, startRealtime } from "../v2/realtime";

export const initializeSocketIO = startRealtime;
/** Safe to call from scripts and tests where no server is running. */
export const getIO = (): any => getServer() ?? { to: () => ({ emit: () => undefined }), emit: () => undefined };
