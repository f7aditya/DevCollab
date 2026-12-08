import { createServer, Server as HttpServer } from "http";
import jwt from "jsonwebtoken";
import { Server as SocketServer } from "socket.io";
import { io as createClient, Socket as ClientSocket } from "socket.io-client";
import { User } from "../modules/auth/models/User";
import { ProjectRoleRepository } from "../modules/projects/repositories/projectRole.repository";
import {
  emitProjectEvent,
  evictProjectMemberSockets,
  evictProjectSockets,
  initializeSocketServer,
  projectRoom,
} from "./socket";

jest.mock("../modules/auth/models/User", () => ({
  User: { findById: jest.fn() },
}));
jest.mock("../modules/projects/repositories/projectRole.repository", () => ({
  ProjectRoleRepository: { findRole: jest.fn() },
}));

const secret = "socket-test-secret";
const userOne = "64a000000000000000000001";
const userTwo = "64a000000000000000000002";
const projectOne = "64b000000000000000000001";
const projectTwo = "64b000000000000000000002";
const memberships = new Map<string, { role: string }>();
const membershipKey = (projectId: string, userId: string) =>
  `${projectId}:${userId}`;

let httpServer: HttpServer;
let socketServer: SocketServer;
let serverUrl: string;
let clients: ClientSocket[];

const makeToken = (userId: string, expiresIn: string | number = "1h") =>
  jwt.sign({ id: userId }, secret, {
    expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
  });

const connectClient = (token?: string): Promise<ClientSocket> =>
  new Promise((resolve, reject) => {
    const client = createClient(serverUrl, {
      auth: token ? { token } : {},
      forceNew: true,
      reconnection: false,
      timeout: 1500,
    });
    clients.push(client);
    client.once("connect", () => resolve(client));
    client.once("connect_error", reject);
  });

const joinProject = (
  client: ClientSocket,
  projectId: string,
): Promise<{ ok: boolean }> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Project join acknowledgement timed out")),
      1500,
    );
    client.emit("project:join", { projectId }, (result: { ok: boolean }) => {
      clearTimeout(timer);
      resolve(result);
    });
  });

beforeAll(() => {
  process.env.JWT_SECRET = secret;
});

beforeEach(async () => {
  clients = [];
  memberships.clear();
  (User.findById as jest.Mock).mockImplementation(async (id: string) => ({
    _id: { toString: () => id },
  }));
  (ProjectRoleRepository.findRole as jest.Mock).mockImplementation(
    async (projectId: string, userId: string) =>
      memberships.get(membershipKey(projectId, userId)) ?? null,
  );

  httpServer = createServer();
  socketServer = initializeSocketServer(httpServer, {
    origin: true,
    credentials: true,
  });
  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string")
    throw new Error("Socket test server did not start");
  serverUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  clients.forEach((client) => client.disconnect());
  await new Promise<void>((resolve) => socketServer.close(() => resolve()));
});

describe("Socket.IO authorization", () => {
  it("rejects missing and invalid tokens", async () => {
    await expect(connectClient()).rejects.toThrow("Authentication required");
    await expect(connectClient("not-a-jwt")).rejects.toThrow(
      "Invalid or expired token",
    );
  });

  it("rejects expired tokens and disconnects a socket when its token expires", async () => {
    const expiredToken = jwt.sign({ id: userOne }, secret, { expiresIn: -1 });
    await expect(connectClient(expiredToken)).rejects.toThrow(
      "Invalid or expired token",
    );

    const client = await connectClient(makeToken(userOne, "1s"));
    await new Promise<void>((resolve) =>
      client.once("disconnect", () => resolve()),
    );
    expect(client.connected).toBe(false);
  }, 7000);

  it("does not let a non-member join a project room", async () => {
    const client = await connectClient(makeToken(userOne));
    expect(await joinProject(client, projectOne)).toEqual({ ok: false });
    expect(
      await socketServer.in(projectRoom(projectOne)).fetchSockets(),
    ).toHaveLength(0);
  });

  it("delivers events to the joined project member but not another project", async () => {
    memberships.set(membershipKey(projectOne, userOne), { role: "MEMBER" });
    memberships.set(membershipKey(projectTwo, userTwo), { role: "MEMBER" });
    const firstClient = await connectClient(makeToken(userOne));
    const secondClient = await connectClient(makeToken(userTwo));
    expect(await joinProject(firstClient, projectOne)).toEqual({ ok: true });
    expect(await joinProject(secondClient, projectTwo)).toEqual({ ok: true });

    const payload = { _id: "task-1", projectId: projectOne };
    const received = new Promise((resolve) =>
      firstClient.once("task:created", resolve),
    );
    const chatPayload = {
      _id: "message-1",
      channelId: "channel-1",
      projectId: projectOne,
    };
    const chatReceived = new Promise((resolve) =>
      firstClient.once("chat:message", resolve),
    );
    const otherProjectListener = jest.fn();
    const otherProjectChatListener = jest.fn();
    secondClient.on("task:created", otherProjectListener);
    secondClient.on("chat:message", otherProjectChatListener);
    emitProjectEvent(projectOne, "task:created", payload);
    emitProjectEvent(projectOne, "chat:message", chatPayload, true);

    expect(await received).toEqual(payload);
    expect(await chatReceived).toEqual(chatPayload);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(otherProjectListener).not.toHaveBeenCalled();
    expect(otherProjectChatListener).not.toHaveBeenCalled();
  });

  it("allows task events for viewers but withholds chat events", async () => {
    memberships.set(membershipKey(projectOne, userOne), { role: "VIEWER" });
    const client = await connectClient(makeToken(userOne));
    expect(await joinProject(client, projectOne)).toEqual({ ok: true });

    const taskReceived = new Promise((resolve) =>
      client.once("task:updated", resolve),
    );
    const chatListener = jest.fn();
    client.on("chat:message", chatListener);
    emitProjectEvent(
      projectOne,
      "chat:message",
      { projectId: projectOne },
      true,
    );
    emitProjectEvent(projectOne, "task:updated", { projectId: projectOne });

    await expect(taskReceived).resolves.toEqual({ projectId: projectOne });
    expect(chatListener).not.toHaveBeenCalled();
  });

  it("does not propagate a socket emit failure to the caller", () => {
    jest.spyOn(socketServer, "to").mockReturnValue({
      emit: () => {
        throw new Error("socket emit failed");
      },
    } as any);

    expect(() =>
      emitProjectEvent(projectOne, "task:created", {}),
    ).not.toThrow();
  });

  it("evicts a removed member and all sockets when a project is deleted", async () => {
    memberships.set(membershipKey(projectOne, userOne), { role: "MEMBER" });
    const memberClient = await connectClient(makeToken(userOne));
    await joinProject(memberClient, projectOne);

    await evictProjectMemberSockets(projectOne, userOne);
    expect(
      await socketServer.in(projectRoom(projectOne)).fetchSockets(),
    ).toHaveLength(0);

    const otherClient = await connectClient(makeToken(userTwo));
    memberships.set(membershipKey(projectTwo, userTwo), { role: "MEMBER" });
    await joinProject(otherClient, projectTwo);
    await evictProjectSockets(projectTwo);
    expect(
      await socketServer.in(projectRoom(projectTwo)).fetchSockets(),
    ).toHaveLength(0);
  });
});
