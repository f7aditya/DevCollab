"use client";

import Cookies from "js-cookie";
import { io, Socket } from "socket.io-client";

const API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api/v1";
const SOCKET_URL = API_URL.replace(/\/api\/v1\/?$/, "");

let projectSocket: Socket | null = null;

export const getProjectSocket = (): Socket => {
  if (!projectSocket) {
    projectSocket = io(SOCKET_URL, {
      autoConnect: false,
      auth: (callback) => callback({ token: Cookies.get("token") }),
    });
  }

  return projectSocket;
};

export const refreshProjectSocketAuth = (): void => {
  if (!projectSocket) return;

  const token = Cookies.get("token");
  if (projectSocket.active) projectSocket.disconnect();
  if (token) projectSocket.connect();
};
