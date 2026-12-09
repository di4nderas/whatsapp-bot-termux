import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const COOKIE_NAME = "wa_bot_pin";
const PIN_PATTERN = /^\d{4}$/;
const DEFAULT_IDLE_MINUTES = 30;
const MIN_IDLE_MINUTES = 1;
const MAX_IDLE_MINUTES = 1440;
const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 5 * 60_000;
const LOGIN_DELAY_MS = 300;

function parseCookies(header) {
  const map = new Map();
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        map.set(name, decodeURIComponent(value));
      } catch {
        map.set(name, value);
      }
    }
  }
  return map;
}

const LOGIN_PAGE = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#0b0f14" />
    <title>PIN · Bot WhatsApp</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: #0b0f14;
        color: #e6edf3;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      }
      .card {
        width: 100%;
        max-width: 340px;
        padding: 28px 24px;
        border: 1px solid #22303c;
        border-radius: 16px;
        background: #111821;
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
        text-align: center;
      }
      .logo {
        display: inline-flex;
        width: 48px;
        height: 48px;
        align-items: center;
        justify-content: center;
        border-radius: 14px;
        background: #25d366;
        color: #06220f;
        font-weight: 800;
        margin-bottom: 12px;
      }
      h1 { font-size: 18px; margin: 0 0 4px; }
      p { margin: 0 0 18px; color: #8b9aaa; font-size: 13px; line-height: 1.5; }
      input {
        width: 100%;
        padding: 14px;
        border-radius: 12px;
        border: 1px solid #22303c;
        background: #0b0f14;
        color: #e6edf3;
        font-size: 28px;
        letter-spacing: 12px;
        text-align: center;
        font-family: ui-monospace, monospace;
      }
      input:focus { outline: none; border-color: #25d366; }
      button {
        width: 100%;
        margin-top: 12px;
        padding: 13px;
        border: 0;
        border-radius: 12px;
        background: #25d366;
        color: #06220f;
        font-weight: 700;
        font-size: 15px;
        cursor: pointer;
      }
      button:disabled { opacity: 0.6; cursor: default; }
      .error { min-height: 18px; margin-top: 12px; color: #ff7b72; font-size: 12px; }
    </style>
  </head>
  <body>
    <form class="card" id="pinForm">
      <div class="logo">WA</div>
      <h1>Bot WhatsApp</h1>
      <p>Introduce el PIN de 4 dígitos para abrir la interfaz.</p>
      <input
        id="pin"
        type="password"
        inputmode="numeric"
        pattern="[0-9]*"
        maxlength="4"
        autocomplete="off"
        autofocus
        aria-label="PIN de 4 dígitos"
      />
      <button id="submit" type="submit">Entrar</button>
      <div class="error" id="message" role="alert"></div>
    </form>
    <script>
      const form = document.getElementById("pinForm");
      const input = document.getElementById("pin");
      const message = document.getElementById("message");
      const submit = document.getElementById("submit");
      let busy = false;

      function lockFor(seconds) {
        input.disabled = true;
        submit.disabled = true;
        let left = seconds;
        message.textContent = "Demasiados intentos. Espera " + left + " s";
        const timer = setInterval(() => {
          left -= 1;
          if (left <= 0) {
            clearInterval(timer);
            input.disabled = false;
            submit.disabled = false;
            message.textContent = "";
            input.focus();
            return;
          }
          message.textContent = "Demasiados intentos. Espera " + left + " s";
        }, 1000);
      }

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;
        const pin = input.value.trim();
        if (!/^\\d{4}$/.test(pin)) {
          message.textContent = "El PIN debe tener 4 dígitos";
          return;
        }
        busy = true;
        submit.disabled = true;
        try {
          const response = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pin }),
          });
          const data = await response.json().catch(() => ({}));
          if (response.ok) {
            window.location.replace("/");
            return;
          }
          message.textContent = data.error || "PIN incorrecto";
          input.value = "";
          if (data.retryAfterMs > 0) {
            lockFor(Math.ceil(data.retryAfterMs / 1000));
          } else {
            input.focus();
          }
        } catch {
          message.textContent = "No se pudo conectar con el bot";
        } finally {
          busy = false;
          if (!input.disabled) submit.disabled = false;
        }
      });

      input.addEventListener("input", () => {
        if (input.value.length === 4) form.requestSubmit();
      });
    </script>
  </body>
</html>`;

export class Security {
  constructor({ file, logger }) {
    this.file = file;
    this.logger = logger;
    this.data = null;
    this.failures = 0;
    this.blockedUntil = 0;
  }

  get enabled() {
    return Boolean(
      this.data?.enabled && this.data?.salt && this.data?.hash && this.data?.secret,
    );
  }

  get idleMinutes() {
    const value = Number(this.data?.idleMinutes);
    if (!Number.isFinite(value)) return DEFAULT_IDLE_MINUTES;
    return Math.min(MAX_IDLE_MINUTES, Math.max(MIN_IDLE_MINUTES, Math.round(value)));
  }

  get idleMs() {
    return this.idleMinutes * 60_000;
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
      idleMinutes: this.idleMinutes,
      updatedAt: new Date().toISOString(),
    };
    await this.save();
    this.failures = 0;
    this.blockedUntil = 0;
    this.logger?.info?.("PIN de acceso activado o actualizado");
  }

  async setIdleMinutes(minutes) {
    if (!this.enabled) {
      throw new TypeError("Activa primero el PIN");
    }
    const value = Number(minutes);
    if (
      !Number.isInteger(value) ||
      value < MIN_IDLE_MINUTES ||
      value > MAX_IDLE_MINUTES
    ) {
      throw new TypeError(
        `El bloqueo debe estar entre ${MIN_IDLE_MINUTES} y ${MAX_IDLE_MINUTES} minutos`,
      );
    }
    this.data.idleMinutes = value;
    await this.save();
    this.logger?.info?.(`Bloqueo automático: ${value} min sin actividad`);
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
    this.logger?.info?.("PIN de acceso desactivado");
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

  issueToken() {
    const expires = Date.now() + this.idleMs;
    const nonce = randomBytes(8).toString("hex");
    const payload = `${expires}.${nonce}`;
    const signature = createHmac("sha256", this.data.secret).update(payload).digest("hex");
    return `${payload}.${signature}`;
  }

  decode(request) {
    if (!this.enabled) return { valid: true, expires: Infinity };
    const token = parseCookies(request.headers.cookie).get(COOKIE_NAME);
    if (!token) return { valid: false };

    const parts = String(token).split(".");
    if (parts.length !== 3) return { valid: false };
    const [expires, nonce, signature] = parts;
    if (
      !/^\d{10,16}$/.test(expires) ||
      !/^[a-f0-9]{16}$/i.test(nonce) ||
      !/^[a-f0-9]{64}$/i.test(signature)
    ) {
      return { valid: false };
    }

    const expected = createHmac("sha256", this.data.secret)
      .update(`${expires}.${nonce}`)
      .digest("hex");
    const actual = Buffer.from(signature, "hex");
    const wanted = Buffer.from(expected, "hex");
    if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
      return { valid: false };
    }

    const expiry = Number(expires);
    return { valid: expiry > Date.now(), expires: expiry };
  }

  isAuthenticated(request) {
    return this.decode(request).valid;
  }

  allow(request) {
    return !this.enabled || this.isAuthenticated(request);
  }

  /**
   * Renueva la cookie cuando le queda menos de la mitad del tiempo de bloqueo.
   * Si queda más que ese tiempo (p. ej. una cookie antigua de 12 h), la recorta
   * al tiempo de inactividad configurado.
   */
  touch(request, response) {
    if (!this.enabled) return;
    const info = this.decode(request);
    if (!info.valid) return;
    const remaining = info.expires - Date.now();
    if (remaining > this.idleMs || remaining < this.idleMs / 2) {
      this.attachCookie(response);
    }
  }

  attachCookie(response) {
    if (!this.enabled) return;
    const token = this.issueToken();
    response.setHeader(
      "Set-Cookie",
      `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${this.idleMinutes * 60}; HttpOnly; SameSite=Strict`,
    );
  }

  clearCookie(response) {
    response.setHeader(
      "Set-Cookie",
      `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`,
    );
  }

  loginPage() {
    return LOGIN_PAGE;
  }
}
