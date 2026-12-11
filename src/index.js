import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AiClient } from "./ai.js";
import { createActivity } from "./activity.js";
import { ChatStore } from "./chat-store.js";
import { DATA_DIR, ROOT_DIR, loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { Scheduler } from "./scheduler.js";
import { Security } from "./security.js";
import { createServer } from "./server.js";
import { Updates, bootGuard, markHealthy } from "./updates.js";
import { WhatsAppBot } from "./whatsapp.js";

const pkg = JSON.parse(readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));

async function main() {
  const logger = createLogger({ level: process.env.LOG_LEVEL || "info" });
  logger.info(`Bot WhatsApp ${pkg.version} iniciando...`);

  const activity = createActivity({ logger });
  activity.add({
    type: "system",
    stage: "system",
    level: "info",
    title: "Bot iniciado",
    detail: `Versión ${pkg.version} · Node ${process.version}`,
  });

  try {
    await bootGuard(logger);
  } catch (error) {
    logger.error(`No se pudo comprobar el estado de la actualización: ${error.message}`);
  }

  const config = await loadConfig();
  const store = new ChatStore({ file: path.join(DATA_DIR, "chats.json"), logger });
  await store.load();

  const security = new Security({
    file: path.join(DATA_DIR, "seguridad.json"),
    logger,
  });
  await security.load();
  if (security.enabled) logger.info("PIN de acceso activo");

  const ai = new AiClient({ config, logger });
  const bot = new WhatsAppBot({
    config,
    dataDir: DATA_DIR,
    logger,
    chatStore: store,
    ai,
    activity,
  });
  const updates = new Updates({ logger });
  const attachmentsDir = path.join(DATA_DIR, "adjuntos");
  const scheduler = new Scheduler({
    file: path.join(DATA_DIR, "programados.json"),
    attachmentsDir,
    logger,
    send: async (item) => {
      if (!item.attachment) {
        return bot.sendText(item.target.jid, item.text, { source: "programado" });
      }
      const buffer = await readFile(path.join(attachmentsDir, item.attachment.file));
      return bot.sendMedia(item.target.jid, {
        buffer,
        kind: item.attachment.kind,
        mime: item.attachment.mime,
        fileName: item.attachment.name,
        voice: item.attachment.voice,
        caption: item.text,
      });
    },
    resolveName: (jid) =>
      jid.endsWith("@g.us") ? bot.resolveGroupName(jid) : store.nameFor(jid),
    onLog: (level, message) => bot.emitLog(level, message),
    onActivity: (event) => activity.add(event),
    countryCode: config.scheduler?.countryCode || "",
  });
  await scheduler.load();
  scheduler.start();
  activity.startTailers(DATA_DIR);

  const { app } = createServer({
    config,
    logger,
    bot,
    ai,
    store,
    updates,
    scheduler,
    security,
    attachmentsDir,
    activity,
    onConfigChange: (next) => {
      bot.setConfig(next);
      ai.setConfig(next);
      scheduler.setConfig(next);
    },
  });

  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST || "127.0.0.1";
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT debe ser un número entre 1 y 65535");
  }

  const server = app.listen(port, host, () => {
    logger.info(`Interfaz disponible en http://${host}:${port}`);
    activity.add({
      type: "system",
      stage: "system",
      level: "ok",
      title: "Interfaz lista",
      detail: `http://${host}:${port}`,
    });
    setTimeout(() => markHealthy(), 15000).unref?.();

    if (bot.hasSession()) {
      logger.info("Sesión guardada encontrada; reconectando con WhatsApp...");
      bot.connect().catch((error) => {
        logger.error(`No se pudo reconectar: ${error.message}`);
      });
    } else {
      logger.info("Sin sesión vinculada. Abre la interfaz y vincula WhatsApp.");
    }
  });

  server.on("error", (error) => {
    logger.error(`No se pudo abrir el puerto ${port}: ${error.message}`);
    process.exit(1);
  });

  if (config.updates?.autoCheck) {
    const interval =
      Math.max(1, Number(config.updates.checkIntervalHours) || 6) * 60 * 60 * 1000;
    const timer = setInterval(() => {
      updates.check().catch((error) => {
        logger.warn(`Comprobación de actualizaciones fallida: ${error.message}`);
      });
    }, interval);
    timer.unref?.();
  }
  setTimeout(() => {
    updates.check().catch(() => {});
  }, 30000).unref?.();

  const shutdown = async (signal) => {
    logger.info(`Cerrando el bot (${signal})...`);
    try {
      await bot.shutdown();
      await store.save();
    } catch (error) {
      logger.warn(`Error al cerrar: ${error.message}`);
    }
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => {
    logger.error(`Promesa no controlada: ${reason?.message || reason}`);
  });
  process.on("uncaughtException", (error) => {
    logger.error(`Excepción no controlada: ${error?.stack || error?.message || error}`);
  });
}

main().catch((error) => {
  console.error("No se pudo iniciar el bot:", error);
  process.exit(1);
});
