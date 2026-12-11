import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const PIN_PATTERN = /^\d{4}$/;
const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 5 * 60_000;
const LOGIN_DELAY_MS = 300;
const STEPUP_TTL_MS = 90_000;

/**
 * El PIN ya no bloquea la interfaz: solo confirma guardados.
 * Al verificarlo se emite un token de un solo uso y de vida corta que la
 * interfaz debe presentar en la petición que guarda el cambio.
 */
export class Security {
  constructor({ file, logger }) {
    this.file = file;
    this.logger = logger;
    this.data = null;
    this.failures = 0;
    this.blockedUntil = 0;
    this.stepupTokens = new Map();
  }

  get enabled() {
    return Boolean(
      this.data?.enabled && this.data?.salt && this.data?.hash && this.data?.secret,
    );
  }

  async load() {
    try {
      const raw = await readFile(this.file, "utf8");
      const data = JSON.parse(raw);
      const valid =
        data &&
        typeof data === "object" &&
        typeof data.salt === "string" &&
        typeof data.hash === "string" &&
        typeof data.secret === "string";
      if (valid) {
        this.data = data;
      } else {
        this.data = null;
        this.logger?.warn?.("seguridad.json no tiene el formato esperado; PIN desactivado");
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        this.logger?.warn?.(`No se pudo leer la seguridad: ${error.message}`);
      }
      this.data = null;
    }
  }

  hashPin(pin, salt) {
    return scryptSync(String(pin), salt, 32).toString("hex");
  }

  async verify(pin) {
    if (!this.enabled || !PIN_PATTERN.test(String(pin ?? ""))) return false;
    const expected = Buffer.from(this.data.hash, "hex");
    const actual = Buffer.from(this.hashPin(pin, this.data.salt), "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  async save() {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.data, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, this.file);
  }

  async setPin(currentPin, newPin) {
    const pin = String(newPin ?? "").trim();
    if (!PIN_PATTERN.test(pin)) {
      throw new TypeError("El PIN debe tener exactamente 4 dígitos");
    }
    if (this.enabled && !(await this.verify(currentPin))) {
      throw new TypeError("El PIN actual no es correcto");
    }

    const salt = randomBytes(16).toString("hex");
    this.data = {
      enabled: true,
      salt,
      hash: this.hashPin(pin, salt),
      secret: randomBytes(32).toString("hex"),
      updatedAt: new Date().toISOString(),
    };
    await this.save();
    this.failures = 0;
    this.blockedUntil = 0;
    this.stepupTokens.clear();
    this.logger?.info?.("PIN para confirmar cambios activado o actualizado");
  }

  async removePin(currentPin) {
    if (!this.enabled) return;
    if (!(await this.verify(currentPin))) {
      throw new TypeError("El PIN actual no es correcto");
    }
    this.data = null;
    await rm(this.file, { force: true });
    this.failures = 0;
    this.blockedUntil = 0;
    this.stepupTokens.clear();
    this.logger?.info?.("PIN para confirmar cambios desactivado");
  }

  async login(pin) {
    if (!this.enabled) return { ok: true };

    const now = Date.now();
    if (now < this.blockedUntil) {
      return {
        ok: false,
        error: "Demasiados intentos; espera un momento",
        retryAfterMs: this.blockedUntil - now,
      };
    }

    await new Promise((resolve) => setTimeout(resolve, LOGIN_DELAY_MS));

    if (await this.verify(pin)) {
      this.failures = 0;
      this.blockedUntil = 0;
      return { ok: true };
    }

    this.failures += 1;
    if (this.failures >= MAX_FAILURES) {
      const extra = this.failures - MAX_FAILURES;
      this.blockedUntil = Date.now() + Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** extra);
      return {
        ok: false,
        error: "Demasiados intentos; espera un momento",
        retryAfterMs: this.blockedUntil - Date.now(),
      };
    }

    const left = MAX_FAILURES - this.failures;
    return {
      ok: false,
      error: `PIN incorrecto (${left} intento${left === 1 ? "" : "s"} más)`,
      remaining: left,
    };
  }

  pruneStepupTokens() {
    const now = Date.now();
    for (const [token, expires] of this.stepupTokens) {
      if (expires <= now) this.stepupTokens.delete(token);
    }
  }

  issueStepupToken() {
    this.pruneStepupTokens();
    const token = randomBytes(24).toString("hex");
    this.stepupTokens.set(token, Date.now() + STEPUP_TTL_MS);
    return token;
  }

  consumeStepupToken(token) {
    this.pruneStepupTokens();
    const key = String(token ?? "");
    if (!key || !this.stepupTokens.has(key)) return false;
    this.stepupTokens.delete(key);
    return true;
  }

  async issueStepup(pin) {
    if (!this.enabled) return { ok: true, token: null };
    const result = await this.login(pin);
    if (!result.ok) return result;
    return { ok: true, token: this.issueStepupToken() };
  }
}
