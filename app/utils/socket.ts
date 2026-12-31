import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import type { Server as HttpServer } from "http";
import { redisConnecion } from "./redis";
import { env } from "./dotenv";
import { WHATSAPP_REALTIME_CHANNEL } from "../hooks/whatsapp/realtimeChannel";
import { JwtUtil } from "./jwt";
import { createHash } from "node:crypto";
import { prisma } from "./prisma";

import { permissionSocketRooms, privateEventRoom } from '../services/permissions/socketPolicy';
import { permissionsForUser } from '../services/permissions/userAccess';

let io: Server;
async function socketIdentity(token: unknown) {
  const claims = typeof token === 'string' ? JwtUtil.verify(token) : null;
  if (!claims || !Number.isSafeInteger(claims.id) || !Number.isSafeInteger(claims.contaId)) throw new Error('Não autorizado');
  const user = await prisma.usuarios.findFirst({ where: { id: claims.id, contaId: claims.contaId, status: 'ATIVO', Contas: { status: 'ATIVO' } }, include: { ...('perfilAcesso' in prisma ? { PerfilAcesso: true as const } : {}) } });
  if (!user || (!claims.imp && (user.tokenVersion ?? 0) !== (claims.tv ?? 0))) throw new Error('Sessão revogada');
  if (claims.imp) {
    const support = await prisma.acessoSuporteLog.findUnique({ where: { id: Number(claims.impSessao) } });
    if (!support || support.encerradoEm || support.expiraEm <= new Date() || support.contaId !== user.contaId || support.usuarioAlvoId !== user.id || support.superAdminId !== claims.impBy) throw new Error('Suporte encerrado');
  }
  return { user, claims, rooms: permissionSocketRooms(user.contaId, await permissionsForUser(user)) };
}

// Também usado após alterações de perfil/status, incluindo sockets de outros workers.
export async function refreshAccountSocketAccess(contaId: number) {
  if (!io) return;
  const sockets = await io.in(`conta:${contaId}`).fetchSockets();
  await Promise.all(sockets.map(async socket => {
    try {
      // Sai primeiro das salas que podem conter dados; falhas de validação não preservam acessos.
      for (const room of socket.rooms) if (room.startsWith(`conta:${contaId}:evento:`)) await socket.leave(room);
      const identity = await socketIdentity(socket.data.accessToken);
      if (identity.user.contaId !== contaId) throw new Error('Conta inválida');
      for (const room of identity.rooms) await socket.join(room);
    } catch { socket.disconnect(true); }
  }));
}

export function initSocket(server: HttpServer) {
  io = new Server(server, {
    cors: { origin: [env.BASE_URL_FRONTEND, ...(env.LOJA_CORS_ALLOWLIST?.split(",").map((value) => value.trim()).filter(Boolean) ?? [])].map((value) => value.replace(/\/+$/, "")), credentials: true },
    // WebSocket puro: evita o handshake multi-request do long-polling, que quebraria
    // sem sticky session no cluster do PM2 (`instances: max`).
    transports: ["websocket"],
  });

  // Redis adapter: propaga os `emit`/broadcast entre TODAS as instâncias do cluster.
  // Sem ele, cada worker PM2 só entrega eventos aos sockets conectados nele mesmo, e
  // um webhook atendido por um worker não alcança clientes conectados em outro.
  const pubClient = redisConnecion;
  const subClient = redisConnecion.duplicate();
  io.adapter(createAdapter(pubClient, subClient));

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const decoded = typeof token === "string" ? JwtUtil.verify(token) : null;
    const userId = Number(decoded?.id);
    const contaId = Number(decoded?.contaId);

    if (decoded && Number.isSafeInteger(userId) && Number.isSafeInteger(contaId)) {
      try {
        const identity = await socketIdentity(token);
        socket.data.userId = identity.user.id;
        socket.data.contaId = identity.user.contaId;
        socket.data.presenceEligible = decoded.imp !== true;
        socket.data.accessToken = token;
        socket.data.accessRooms = identity.rooms;
        socket.data.tokenExpiresAt = Number(identity.claims.exp) * 1000;
        return next();
      } catch { return next(new Error('Não autorizado')); }
    }

    const rawTokens = Array.isArray(socket.handshake.auth?.restaurantTrackingTokens)
      ? socket.handshake.auth.restaurantTrackingTokens
        .filter((value: unknown): value is string => typeof value === "string" && value.length >= 32)
        .slice(0, 10)
      : [];
    const publicSlug = typeof socket.handshake.auth?.restaurantPublicSlug === "string"
      ? socket.handshake.auth.restaurantPublicSlug.trim().toLowerCase()
      : "";
    let publicRestaurantContaId: number | null = null;
    if (publicSlug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(publicSlug)) {
      const config = await prisma.restauranteConfig.findUnique({ where: { slug: publicSlug }, select: { ativo: true, contaId: true } });
      if (config?.ativo) {
        socket.data.restaurantPublicSlug = publicSlug;
        publicRestaurantContaId = config.contaId;
      }
    }
    if (!rawTokens.length) {
      if (socket.data.restaurantPublicSlug) return next();
      return next(new Error("Não autorizado"));
    }
    const hashes = rawTokens.map((trackingToken) => createHash("sha256").update(trackingToken).digest("hex"));
    try {
      const orders = await prisma.restaurantePedido.findMany({
        where: { trackingTokenHash: { in: hashes }, ...(publicRestaurantContaId ? { contaId: publicRestaurantContaId } : {}) },
        select: { id: true },
      });
      if (!orders.length && !socket.data.restaurantPublicSlug) return next(new Error("Não autorizado"));
      socket.data.restaurantPublicOrderIds = orders.map((order) => order.id);
      return next();
    } catch (error) {
      return next(error as Error);
    }
  });

  subClient.on("error", (error) => {
    console.error("[socket] Falha no cliente Redis (sub) do adapter", error);
  });

  const whatsappRealtimeSubscriber = redisConnecion.duplicate();
  void whatsappRealtimeSubscriber.subscribe(WHATSAPP_REALTIME_CHANNEL);
  whatsappRealtimeSubscriber.on("message", (channel, raw) => {
    if (channel !== WHATSAPP_REALTIME_CHANNEL) return;
    try {
      const message = JSON.parse(raw);
      if (!message?.contaId || !message?.event) return;
      // Cada worker HTTP recebe o pub/sub; `local` evita que o Redis adapter rebroadcast
      // novamente para todos os workers e duplique o evento em cada cliente.
      io.local.to(privateEventRoom(message.contaId, message.event)).emit(message.event, message.body);
    } catch (error) {
      console.warn("[socket] Evento realtime do WhatsApp inválido", error);
    }
  });
  whatsappRealtimeSubscriber.on("error", (error) => {
    console.error("[socket] Falha no subscriber realtime do WhatsApp", error);
  });

  io.on("connection", (socket) => {
    console.log(`Cliente conectado: ${socket.id}`);

    // Guarda qual conta o socket está vinculado atualmente
    let contaAtual: number | null = null;
    for (const orderId of socket.data.restaurantPublicOrderIds || []) {
      socket.join(`restaurante:pedido-publico:${orderId}`);
    }
    if (socket.data.restaurantPublicSlug) socket.join(`restaurante:cardapio-publico:${socket.data.restaurantPublicSlug}`);

    socket.on("entrarNaConta", async (requestedContaId: number) => {
      const contaId = Number(socket.data.contaId);
      if (!contaId || Number(requestedContaId) !== contaId) return;

      const room = `conta:${contaId}`;

      // 🔸 Se já estiver na mesma conta, ignora
      if (contaAtual === contaId) {
        console.log(`Socket ${socket.id} já está na sala ${room}`);
        return;
      }

      // 🔸 Se já estiver em outra conta, sai da anterior
      if (contaAtual) {
        const oldRoom = `conta:${contaAtual}`;
        socket.leave(oldRoom);
        console.log(`Socket ${socket.id} saiu da sala ${oldRoom}`);
      }

      // 🔸 Entra na nova sala
      try {
        const identity = await socketIdentity(socket.data.accessToken);
        await socket.join(room);
        for (const allowedRoom of identity.rooms) await socket.join(allowedRoom);
        contaAtual = contaId;
      } catch { socket.disconnect(true); return; }
      console.log(`Socket ${socket.id} entrou na sala ${room}, total de conexões: ${io.sockets.adapter.rooms.get(room)?.size}`);
    });
    socket.on("sairDaConta", (requestedContaId: number) => {
      const contaId = Number(socket.data.contaId);
      if (!contaId || Number(requestedContaId) !== contaId) return;

      const room = `conta:${contaId}`;

      socket.leave(room);
      for (const privateRoom of socket.rooms) if (privateRoom.startsWith(`${room}:evento:`)) socket.leave(privateRoom);
      contaAtual = null;
      console.log(`Socket ${socket.id} saiu da sala ${room}, total de conexões: ${io.sockets.adapter.rooms.get(room)?.size}`);
    });

    const expiry = socket.data.tokenExpiresAt ? setTimeout(() => socket.disconnect(true), Math.max(1, socket.data.tokenExpiresAt - Date.now())) : null;
    expiry?.unref();
    // Revalida módulos e sessões revogadas externamente, sem depender de novo JWT.
    const recheck = socket.data.userId ? setInterval(() => {
      if (!contaAtual) return;
      void (async () => {
        try {
          const identity = await socketIdentity(socket.data.accessToken);
          const desired = new Set(identity.rooms);
          for (const room of socket.rooms) if (room.startsWith(`conta:${contaAtual}:evento:`) && !desired.has(room)) await socket.leave(room);
          for (const room of desired) await socket.join(room);
        } catch { socket.disconnect(true); }
      })();
    }, 60_000) : null;
    recheck?.unref();
    socket.on("disconnect", () => {
      if (expiry) clearTimeout(expiry);
      if (recheck) clearInterval(recheck);
      console.log(`Cliente desconectado: ${socket.id}`);
    });
  });

  return io;
}

export function getIO(): Server {
  if (!io) throw new Error("Socket.IO não inicializado");
  return io;
}
