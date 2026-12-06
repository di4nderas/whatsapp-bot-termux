import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { DATA_DIR, ROOT_DIR } from "./config.js";

const execFileAsync = promisify(execFile);

const PENDING_PATH = path.join(DATA_DIR, "update-pending.json");
const LAST_PATH = path.join(DATA_DIR, "last-update.json");
const CHECK_TTL_MS = 60_000;
const MAX_BOOT_ATTEMPTS = 3;

function readState(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeState(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function isGitRepo() {
  return existsSync(path.join(ROOT_DIR, ".git"));
}

async function run(command, args, { timeout = 30000, cwd = ROOT_DIR } = {}) {
  const { stdout } = await execFileAsync(command, args, {
    cwd,
    timeout,
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "echo",
      SSH_ASKPASS: "echo",
    },
  });
  return stdout.trim();
}

function git(args, options) {
  return run("git", ["-C", ROOT_DIR, ...args], options);
}

function npmInstall() {
  return run(
    "npm",
    ["install", "--omit=dev", "--omit=peer", "--omit=optional", "--no-audit", "--no-fund"],
    { timeout: 10 * 60 * 1000 },
  );
}

export class Updates extends EventEmitter {
  constructor({ logger }) {
    super();
    this.logger = logger;
    this.cached = null;
    this.cachedAt = 0;
  }

  lastCheck() {
    return this.cached;
  }

  async check({ force = false } = {}) {
    if (!force && this.cached && Date.now() - this.cachedAt < CHECK_TTL_MS) {
      return this.cached;
    }

    if (!isGitRepo()) {
      this.cached = {
        available: false,
        reason: "no-git",
        message:
          "Esta carpeta todavía no es un repositorio git. Súbela a GitHub y clónala en la tablet para activar las actualizaciones.",
        checkedAt: Date.now(),
      };
      this.cachedAt = Date.now();
      this.emit("checked", this.cached);
      return this.cached;
    }

    try {
      const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
      const current = await git(["rev-parse", "--short", "HEAD"]);
      const dirty = Boolean(await git(["status", "--porcelain"]));

      let upstream = null;
      try {
        upstream = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
      } catch {
        upstream = null;
      }

      if (!upstream) {
        this.cached = {
          available: true,
          branch,
          current,
          upstream: null,
          behind: 0,
          commits: [],
          dirty,
          noUpstream: true,
          message:
            "El repositorio no tiene una rama remota configurada. Añade el remoto para recibir actualizaciones.",
          checkedAt: Date.now(),
        };
        this.cachedAt = Date.now();
        this.emit("checked", this.cached);
        return this.cached;
      }

      await git(["fetch", "--quiet", "--prune"], { timeout: 45000 });
      const behind = Number(await git(["rev-list", "--count", "HEAD..@{u}"])) || 0;
      const logOutput = await git([
        "log",
        "-n",
        "20",
        "--pretty=format:%h%x1f%s%x1f%an%x1f%ar%x1e",
        "HEAD..@{u}",
      ]);

      const commits = logOutput
        .split("\x1e")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [hash, subject, author, when] = line.split("\x1f");
          return { hash, subject, author, when };
        });

      this.cached = {
        available: true,
        branch,
        current,
        upstream,
        behind,
        commits,
        dirty,
        noUpstream: false,
        checkedAt: Date.now(),
      };
      this.cachedAt = Date.now();
      this.emit("checked", this.cached);
      return this.cached;
    } catch (error) {
      this.cached = {
        available: true,
        error: error.message,
        checkedAt: Date.now(),
      };
      this.cachedAt = Date.now();
      this.emit("checked", this.cached);
      return this.cached;
    }
  }

  async apply() {
    if (!isGitRepo()) {
      throw new Error("La carpeta no es un repositorio git");
    }

    const info = await this.check({ force: true });
    if (info.error) throw new Error(info.error);
    if (info.noUpstream) throw new Error(info.message);
    if (!info.behind) {
      return { ok: true, updated: false, message: "No hay actualizaciones pendientes" };
    }
    if (info.dirty) {
      throw new Error(
        "Hay cambios locales sin confirmar en el código. Confírmalos o descártalos antes de actualizar.",
      );
    }

    const previous = await git(["rev-parse", "HEAD"]);
    writeState(PENDING_PATH, { previous, startedAt: Date.now(), attempts: 0 });

    try {
      this.logger.info(`Aplicando actualización desde ${info.upstream}...`);
      await git(["pull", "--ff-only"], { timeout: 120000 });

      const changed = await git(["diff", "--name-only", previous, "HEAD"]);
      if (/(^|\n)(package\.json|package-lock\.json)(\r?\n|$)/.test(changed)) {
        this.logger.info("Dependencias cambiaron; ejecutando npm install...");
        await npmInstall();
      }

      const current = await git(["rev-parse", "--short", "HEAD"]);
      writeState(LAST_PATH, { result: "applied", previous, at: Date.now() });
      this.logger.info(`Actualización aplicada: ${current}. Reiniciando...`);
      this.cached = null;
      return {
        ok: true,
        updated: true,
        previous: previous.slice(0, 7),
        current,
        restart: true,
      };
    } catch (error) {
      this.logger.error(`La actualización falló: ${error.message}`);
      try {
        await git(["reset", "--hard", previous]);
        await npmInstall().catch(() => {});
      } catch (rollbackError) {
        this.logger.error(`No se pudo restaurar automáticamente: ${rollbackError.message}`);
      }
      rmSync(PENDING_PATH, { force: true });
      throw new Error(`La actualización falló y se restauró la versión anterior: ${error.message}`);
    }
  }

  async rollback() {
    if (!isGitRepo()) throw new Error("La carpeta no es un repositorio git");

    const pending = readState(PENDING_PATH);
    const last = readState(LAST_PATH);
    const previous = pending?.previous || last?.previous;
    if (!previous) {
      throw new Error("No hay una versión anterior guardada para restaurar");
    }

    await git(["reset", "--hard", previous]);
    await npmInstall();
    rmSync(PENDING_PATH, { force: true });
    writeState(LAST_PATH, { result: "rollback", at: Date.now(), previous: null });
    this.cached = null;
    this.logger.warn(`Versión anterior restaurada: ${previous.slice(0, 7)}`);
    return { ok: true, restart: true, current: previous.slice(0, 7) };
  }
}

/**
 * Se ejecuta antes de arrancar el bot. Si hay una actualización pendiente que
 * ya provocó varios arranques fallidos, restaura el commit anterior.
 */
export async function bootGuard(logger) {
  if (!isGitRepo()) return { skipped: true };

  const pending = readState(PENDING_PATH);
  if (!pending?.previous) return { pending: false };

  pending.attempts = (pending.attempts || 0) + 1;

  if (pending.attempts > MAX_BOOT_ATTEMPTS) {
    logger.warn(
      `La actualización falló ${MAX_BOOT_ATTEMPTS} veces. Restaurando ${pending.previous.slice(0, 7)}...`,
    );
    try {
      await git(["reset", "--hard", pending.previous]);
      await npmInstall();
      rmSync(PENDING_PATH, { force: true });
      writeState(LAST_PATH, { result: "rollback", at: Date.now(), previous: null });
      logger.warn("Versión anterior restaurada correctamente.");
      return { rolledBack: true };
    } catch (error) {
      logger.error(`No se pudo restaurar la versión anterior: ${error.message}`);
      return { rolledBack: false, error: error.message };
    }
  }

  writeState(PENDING_PATH, pending);
  logger.info(
    `Comprobando el arranque tras la actualización (intento ${pending.attempts}/${MAX_BOOT_ATTEMPTS}).`,
  );
  return { pending: true, attempts: pending.attempts };
}

export function markHealthy() {
  const pending = readState(PENDING_PATH);
  if (!pending) return;
  writeState(LAST_PATH, { result: "ok", previous: pending.previous, at: Date.now() });
  rmSync(PENDING_PATH, { force: true });
}

export function lastUpdateInfo() {
  return readState(LAST_PATH);
}
