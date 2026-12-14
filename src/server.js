import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import express from "express";
import {
  DATA_DIR,
  ROOT_DIR,
  deepMerge,
  getDefaults,
  listBackups,
  loadConfig,
  normalizeConfig,
  readBackup,
  resetConfig,
  saveConfig,
} from "./config.js";
import {
  MAX_UPLOAD_BYTES,
  isAttachmentId,
  saveUpload,
  typeForFile,
} from "./attachments.js";
import { lastUpdateInfo } from "./updates.js";

export function createServer({
  config,
  logger,
  bot,
  ai,
  store,
  updates,
  scheduler,
  security,
  attachmentsDir = path.join(DATA_DIR, "adjuntos"),
  onConfigChange,
  activity = null,
}) {
  const app = express();
  const clients = new Set();
  const bootedAt = Date.now();
  const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));

  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const response of clients) {
      try {
        response.write(payload);
      } catch {
        clients.delete(response);
      }
    }
  };

  bot.on("state", (snapshot) => broadcast("state", snapshot));
  bot.on("log", (entry) => broadcast("log", entry));
  bot.on("chat", (payload) => broadcast("chat", payload));
  updates.on("checked", (result) => broadcast("updates", result));
  activity?.onEvent((item) => {
    broadcast("activity", { item, summary: activity.summary() });
  });

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok", uptime: Math.floor((Date.now() - bootedAt) / 1000) });
  });

  app.get("/api/auth/estado", (_request, response) => {
    response.json({
      enabled: security.enabled,
      mode: "stepup",
    });
  });

  // El PIN no abre la interfaz: confirma un guardado concreto y entrega un
  // token de un solo uso para la petición que hace el cambio.
  app.post("/api/auth/stepup", async (request, response) => {
    const result = await security.issueStepup(request.body?.pin);
    if (!result.ok) {
      if (result.retryAfterMs) {
        response.setHeader("Retry-After", Math.ceil(result.retryAfterMs / 1000));
      }
      response.status(401).json({
        error: result.error,
        retryAfterMs: result.retryAfterMs || 0,
        remaining: result.remaining,
      });
      return;
    }
    response.json({ ok: true, token: result.token });
  });

  app.post("/api/auth/pin", async (request, response) => {
    await security.setPin(request.body?.currentPin, request.body?.newPin);
    response.json({ ok: true, enabled: true });
  });

  app.post("/api/auth/pin/remove", async (request, response) => {
    await security.removePin(request.body?.currentPin);
    response.json({ ok: true, enabled: false });
  });

  // Ver sin PIN; guardar, solo con el token de un PIN recién ingresado.
  app.use((request, response, next) => {
    if (request.path.startsWith("/api/auth/")) {
      next();
      return;
    }
    if (!request.path.startsWith("/api/")) {
      next();
      return;
    }
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      next();
      return;
    }
    if (!security.enabled) {
      next();
      return;
    }
    if (security.consumeStepupToken(request.get("x-stepup-token"))) {
      next();
      return;
    }
    response.status(401).json({
      error: "Introduce el PIN para guardar el cambio",
      pinRequired: true,
    });
  });

  app.get("/api/state", (_request, response) => {
    response.json({
      app: {
        name: pkg.name,
        version: pkg.version,
        node: process.version,
        uptime: Math.floor((Date.now() - bootedAt) / 1000),
        dataDir: DATA_DIR,
        root: ROOT_DIR,
      },
      bot: bot.snapshot(),
      config: bot.config,
      updates: updates.lastCheck(),
      lastUpdate: lastUpdateInfo(),
      activity: activity?.summary() || null,
    });
  });

  app.get("/api/activity", (request, response) => {
    const limit = Number.parseInt(String(request.query.limit || "200"), 10);
    response.json({
      items: activity?.list({ limit, type: request.query.type }) || [],
      summary: activity?.summary() || null,
      mode: "session",
    });
  });

  app.get("/api/events", (request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write("retry: 3000\n\n");
    response.write(`event: state\ndata: ${JSON.stringify(bot.snapshot())}\n\n`);
    clients.add(response);

    const heartbeat = setInterval(() => {
      try {
        response.write(": ping\n\n");
      } catch {
        clients.delete(response);
      }
    }, 25000);
    heartbeat.unref?.();

    request.on("close", () => {
      clearInterval(heartbeat);
      clients.delete(response);
    });
  });

  app.get("/api/config", (_request, response) => {
    response.json({ config: bot.config });
  });

  app.put("/api/config", async (request, response) => {
    const defaults = await getDefaults();
    const normalized = normalizeConfig(request.body?.config ?? request.body, defaults);
    const saved = await saveConfig(normalized);
    onConfigChange(saved);
    activity?.add({
      type: "system",
      stage: "system",
      level: "info",
      title: "Configuración guardada",
      detail: "Cambios aplicados al bot",
    });
    response.json({ config: saved });
  });

  app.post("/api/config/reset", async (_request, response) => {
    const fresh = await resetConfig();
    onConfigChange(fresh);
    activity?.add({
      type: "system",
      stage: "system",
      level: "warn",
      title: "Configuración restablecida",
      detail: "Se volvieron a los valores por defecto",
    });
    response.json({ config: fresh });
  });

  app.get("/api/backups", async (_request, response) => {
    response.json({ backups: await listBackups() });
  });

  app.post("/api/backups/restore", async (request, response) => {
    const name = String(request.body?.name ?? "");
    const patch = await readBackup(name);
    const defaults = await getDefaults();
    const merged = normalizeConfig(deepMerge(defaults, patch), defaults);
    const saved = await saveConfig(merged);
    onConfigChange(saved);
    response.json({ config: saved });
  });

  app.post("/api/connect", async (_request, response) => {
    await bot.connect();
    response.json({ bot: bot.snapshot() });
  });

  app.post("/api/qr", async (_request, response) => {
    await bot.restartForQr();
    response.json({ bot: bot.snapshot() });
  });

  app.post("/api/pairing", async (request, response) => {
    const pairingCode = await bot.requestPairingCode(request.body?.phoneNumber);
    response.json({ pairingCode, bot: bot.snapshot() });
  });

  app.post("/api/logout", async (_request, response) => {
    const snapshot = await bot.logout();
    response.json({ bot: snapshot });
  });

  app.post("/api/disconnect", async (_request, response) => {
    const snapshot = await bot.disconnect();
    response.json({ bot: snapshot });
  });

  app.get("/api/chats", (_request, response) => {
    response.json({ chats: store.list() });
  });

  app.get("/api/groups", async (_request, response) => {
    response.json({ groups: await bot.listGroups() });
  });

  app.get("/api/chats/:jid/messages", (request, response) => {
    response.json({ messages: store.messagesFor(request.params.jid) });
  });

  app.post("/api/messages", async (request, response) => {
    const result = await bot.sendText(request.body?.to, request.body?.text);
    response.status(201).json(result);
  });

  app.get("/api/programados", (_request, response) => {
    response.json({ items: scheduler.list() });
  });

  app.post("/api/programados", async (request, response) => {
    const item = await scheduler.create(request.body || {});
    response.status(201).json(item);
  });

  app.post(
    "/api/programados/adjuntos",
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
    async (request, response) => {
      const buffer = request.body;
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new TypeError("El archivo está vacío");
      }
      let name = "";
      try {
        name = decodeURIComponent(String(request.headers["x-file-name"] || ""));
      } catch {
        name = "";
      }
      const attachment = await saveUpload(attachmentsDir, buffer, {
        mime: request.headers["content-type"],
        name,
      });
      response.status(201).json({ attachment });
    },
  );

  app.get("/api/programados/adjuntos/:id", async (request, response) => {
    const id = String(request.params.id || "");
    const info = typeForFile(id);
    if (!isAttachmentId(id) || !info) throw new TypeError("Adjunto no válido");
    const file = path.join(attachmentsDir, id);
    const stats = await stat(file).catch(() => null);
    if (!stats?.isFile()) {
      response.status(404).json({ error: "Adjunto no encontrado" });
      return;
    }
    response.setHeader("Content-Type", info.mime);
    response.setHeader("Content-Length", stats.size);
    response.setHeader("Cache-Control", "private, max-age=86400");
    const stream = createReadStream(file);
    stream.on("error", () => response.destroy());
    stream.pipe(response);
  });

  app.post("/api/programados/:id/cancelar", async (request, response) => {
    response.json(await scheduler.cancel(request.params.id));
  });

  app.delete("/api/programados/:id", async (request, response) => {
    response.json(await scheduler.remove(request.params.id));
  });

  app.get("/api/photos/groups", async (_request, response) => {
    response.json({ groups: await bot.listGroups() });
  });

  app.post("/api/photos/test-telegram", async (_request, response) => {
    response.json(await bot.photoArchive.testTelegram());
  });

  app.post("/api/photos/test-webhook", async (_request, response) => {
    response.json(await bot.photoArchive.testWebhook());
  });

  app.get("/api/photos/telegram-chats", async (_request, response) => {
    response.json(await bot.photoArchive.listTelegramChats());
  });

  app.post("/api/photos/flush", async (_request, response) => {
    await bot.photoArchive.flushAll();
    response.json({ photos: bot.photoArchive.snapshot() });
  });

  app.get("/api/photos/diagnostico", async (_request, response) => {
    response.json(await bot.photoArchive.diagnostico());
  });

  app.post("/api/resguardos/test-telegram", async (_request, response) => {
    response.json(await bot.resguardoReports.testTelegram());
  });

  app.post("/api/resguardos/test-webhook", async (_request, response) => {
    response.json(await bot.resguardoReports.testWebhook());
  });

  app.post("/api/resguardos/test-google", async (_request, response) => {
    response.json(await bot.resguardoReports.testGoogleAi());
  });

  app.get("/api/resguardos/telegram-chats", async (_request, response) => {
    response.json(await bot.resguardoReports.listTelegramChats());
  });

  app.post("/api/resguardos/flush", async (_request, response) => {
    await bot.resguardoReports.flushAll();
    response.json({ resguardos: bot.resguardoReports.snapshot() });
  });

  app.get("/api/resguardos/diagnostico", async (request, response) => {
    response.json(
      await bot.resguardoReports.diagnostico({
        desde: request.query.desde,
        hasta: request.query.hasta,
        servicio: request.query.servicio,
        texto: request.query.texto,
        limite: request.query.limite,
      }),
    );
  });

  app.get("/api/asistencia/diagnostico", async (_request, response) => {
    response.json(await bot.asistencia.diagnostico());
  });

  app.get("/api/asistencia/telegram-chats", async (_request, response) => {
    response.json(await bot.asistencia.detectTelegramChats());
  });

  app.post("/api/asistencia/test-telegram", async (_request, response) => {
    response.json({ telegram: await bot.asistencia.testTelegram() });
  });

  app.post("/api/asistencia/test-webhook", async (_request, response) => {
    response.json({ webhook: await bot.asistencia.testWebhook() });
  });

  app.post("/api/asistencia/flush", async (_request, response) => {
    await bot.asistencia.flushAll();
    response.json({ asistencia: bot.asistencia.snapshot() });
  });

  app.get("/api/ai/status", async (_request, response) => {
    const result = await ai.listModels();
    response.json({
      ...result,
      enabled: Boolean(bot.config.ai?.enabled),
      model: bot.config.ai?.model || null,
    });
  });

  app.post("/api/ai-mentions/test", async (_request, response) => {
    response.json(await bot.aiResponder.test());
  });

  app.post("/api/ai/test", async (request, response) => {
    const prompt = String(request.body?.prompt ?? "").trim();
    if (!prompt) throw new TypeError("Escribe una pregunta para probar el modelo");
    const result = await ai.reply({ text: prompt, history: [] });
    response.json(result);
  });

  app.get("/api/updates", async (request, response) => {
    response.json(await updates.check({ force: request.query.force === "1" }));
  });

  app.post("/api/updates/apply", async (_request, response) => {
    const result = await updates.apply();
    activity?.add({
      type: "system",
      stage: "system",
      level: result.ok === false ? "error" : "ok",
      title: "Actualización aplicada",
      detail: String(result.message || result.result || "Proceso completado").slice(0, 160),
    });
    response.json(result);
    if (result.restart) {
      setTimeout(() => process.exit(42), 800);
    }
  });

  app.post("/api/updates/rollback", async (_request, response) => {
    const result = await updates.rollback();
    activity?.add({
      type: "system",
      stage: "system",
      level: result.ok === false ? "error" : "warn",
      title: "Actualización revertida",
      detail: String(result.message || result.result || "Proceso completado").slice(0, 160),
    });
    response.json(result);
    if (result.restart) {
      setTimeout(() => process.exit(42), 800);
    }
  });

  app.get("/api/logs", (_request, response) => {
    response.json({ logs: logger.history.slice(-200) });
  });

  app.delete("/api/logs", (_request, response) => {
    logger.history.length = 0;
    response.status(204).end();
  });

  app.use("/api", (_request, response) => {
    response.status(404).json({ error: "Ruta no encontrada" });
  });

  app.use(
    express.static(path.join(ROOT_DIR, "public"), {
      extensions: ["html"],
      etag: true,
      maxAge: 0,
    }),
  );

  app.use((error, _request, response, _next) => {
    const message = error?.message || "Error interno";
    const status =
      error?.statusCode ||
      error?.status ||
      (error instanceof TypeError
        ? 400
        : /no está conectado|not connected/i.test(message)
          ? 409
          : /no válido|inválido/i.test(message)
            ? 400
            : 500);
    if (status >= 500) {
      logger.error(`Petición fallida: ${message}`);
    }
    response
      .status(status)
      .json({ error: status === 413 ? "El archivo es demasiado grande (máximo 20 MB)" : message });
  });

  return { app, broadcast, bootedAt };
}
