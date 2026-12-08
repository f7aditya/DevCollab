import mongoose from "mongoose";
import { Server as HttpServer } from "http";
import { CorsOptions } from "cors";
import { Server, Socket } from "socket.io";
import { User } from "../modules/auth/models/User";
import { ProjectRoleRepository } from "../modules/projects/repositories/projectRole.repository";
import { ProjectRoleType } from "../modules/projects/models/ProjectRole";
import { verifyToken } from "./utils/jwt";

const MAX_TIMEOUT = 2_147_483_647;
const CHAT_ROLES: ProjectRoleType[] = [
  "OWNER",
  "ADMIN",
  "MAINTAINER",
  "MEMBER",
];

let socketServer: Server | undefined;

export const projectRoom = (projectId: string) => `project:${projectId}`;
export const projectChatRoom = (projectId: string) =>
  `${projectRoom(projectId)}:chat`;
const userRoom = (userId: string) => `user:${userId}`;

const readProjectId = (payload: unknown): string | undefined => {
  if (typeof payload === "string") return payload;
  if (payload && typeof payload === "object" && "projectId" in payload) {
    const projectId = (payload as { projectId?: unknown }).projectId;
    return typeof projectId === "string" ? projectId : undefined;
  }
  return undefined;
};

const scheduleTokenExpiry = (
  socket: Socket,
  expiresAt: number,
): NodeJS.Timeout | undefined => {
  const remaining = expiresAt - Date.now();
  if (remaining <= 0) {
    socket.disconnect(true);
    return undefined;
  }

  return setTimeout(
    () => {
      if (expiresAt <= Date.now()) {
        socket.disconnect(true);
        return;
      }
      socket.data.tokenExpiryTimer = scheduleTokenExpiry(socket, expiresAt);
    },
    Math.min(remaining, MAX_TIMEOUT),
  );
};

export const initializeSocketServer = (
  httpServer: HttpServer,
  corsOptions: CorsOptions,
): Server => {
  socketServer = new Server(httpServer, { cors: corsOptions });

  socketServer.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string" || token.length === 0) {
      next(new Error("Authentication required"));
      return;
    }

    try {
      const decoded = verifyToken(token);
      if (typeof decoded.id !== "string" || typeof decoded.exp !== "number") {
        next(new Error("Invalid or expired token"));
        return;
      }

      const user = await User.findById(decoded.id);
      if (!user) {
        next(new Error("Invalid or expired token"));
        return;
      }

      socket.data.userId = user._id.toString();
      socket.data.tokenExpiresAt = decoded.exp * 1000;
      next();
    } catch {
      next(new Error("Invalid or expired token"));
    }
  });

  socketServer.on("connection", (socket) => {
    const userId = socket.data.userId as string;
    const expiresAt = socket.data.tokenExpiresAt as number;
    socket.join(userRoom(userId));
    socket.data.tokenExpiryTimer = scheduleTokenExpiry(socket, expiresAt);

    socket.on(
      "project:join",
      async (
        payload: unknown,
        acknowledge?: (result: { ok: boolean }) => void,
      ) => {
        const projectId = readProjectId(payload);
        if (!projectId || !mongoose.Types.ObjectId.isValid(projectId)) {
          acknowledge?.({ ok: false });
          return;
        }

        try {
          const role = await ProjectRoleRepository.findRole(projectId, userId);
          if (!role) {
            acknowledge?.({ ok: false });
            return;
          }

          await socket.join(projectRoom(projectId));
          if (CHAT_ROLES.includes(role.role)) {
            await socket.join(projectChatRoom(projectId));
          } else {
            await socket.leave(projectChatRoom(projectId));
          }
          acknowledge?.({ ok: true });
        } catch {
          acknowledge?.({ ok: false });
        }
      },
    );

    socket.on("project:leave", (payload: unknown) => {
      const projectId = readProjectId(payload);
      if (!projectId) return;
      void socket.leave(projectRoom(projectId));
      void socket.leave(projectChatRoom(projectId));
    });

    socket.on("disconnect", () => {
      clearTimeout(socket.data.tokenExpiryTimer);
    });
  });

  return socketServer;
};

export const emitProjectEvent = (
  projectId: string,
  event: string,
  payload: unknown,
  chatOnly = false,
): void => {
  try {
    const room = chatOnly ? projectChatRoom(projectId) : projectRoom(projectId);
    socketServer?.to(room).emit(event, payload);
  } catch (error) {
    console.error(`Socket event ${event} could not be emitted`, error);
  }
};

export const syncProjectMemberRole = async (
  projectId: string,
  userId: string,
  role: ProjectRoleType,
): Promise<void> => {
  try {
    const projectSockets = await socketServer
      ?.in(projectRoom(projectId))
      .fetchSockets();
    for (const socket of projectSockets ?? []) {
      if (socket.data.userId !== userId) continue;
      if (CHAT_ROLES.includes(role)) {
        await socket.join(projectChatRoom(projectId));
      } else {
        await socket.leave(projectChatRoom(projectId));
      }
    }
  } catch (error) {
    console.error("Socket project-role synchronization failed", error);
  }
};

export const evictProjectMemberSockets = async (
  projectId: string,
  userId: string,
): Promise<void> => {
  try {
    await socketServer
      ?.in(userRoom(userId))
      .socketsLeave([projectRoom(projectId), projectChatRoom(projectId)]);
  } catch (error) {
    console.error("Socket project-member eviction failed", error);
  }
};

export const evictProjectSockets = async (projectId: string): Promise<void> => {
  try {
    await socketServer
      ?.in(projectRoom(projectId))
      .socketsLeave([projectRoom(projectId), projectChatRoom(projectId)]);
  } catch (error) {
    console.error("Socket project eviction failed", error);
  }
};
