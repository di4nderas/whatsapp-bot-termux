/**
 * Autenticación con Microsoft 365 por "device code" (sin navegador ni secreto).
 * Guarda el refresh token en data/tokens.json para no volver a pedir login.
 */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const AUTHORITY = "https://login.microsoftonline.com";
const GRAPH = "https://graph.microsoft.com/v1.0";

export class MsAuth {
  constructor({ tenantId, clientId, scopes, dataDir }) {
    if (!tenantId) throw new Error("Falta el ID de inquilino (tenantId)");
    if (!clientId) throw new Error("Falta el ID de aplicación (clientId)");
    if (!dataDir) throw new Error("Falta la carpeta de datos");

    this.tenantId = tenantId;
    this.clientId = clientId;
    this.scopes = scopes;
    this.dataDir = dataDir;
    this.tokenPath = path.join(dataDir, "tokens.json");
    this.tokens = null;
  }

  async load() {
    try {
      this.tokens = JSON.parse(await readFile(this.tokenPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw new Error(`No se pudo leer ${this.tokenPath}: ${error.message}`);
      }
      this.tokens = null;
    }
    return this.tokens;
  }

  async save(tokens) {
    await mkdir(this.dataDir, { recursive: true });
    this.tokens = tokens;
    await writeFile(this.tokenPath, JSON.stringify(tokens, null, 2), "utf8");
    try {
      await chmod(this.tokenPath, 0o600);
    } catch {
      /* En Windows no aplica permisos POSIX */
    }
    return tokens;
  }

  async postForm(url, params) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  }

  async requestDeviceCode() {
    const { response, data } = await this.postForm(
      `${AUTHORITY}/${this.tenantId}/oauth2/v2.0/devicecode`,
      { client_id: this.clientId, scope: this.scopes },
    );

    if (!response.ok) {
      throw new Error(
        `Microsoft rechazó la solicitud: ${data.error_description || data.error || response.status}`,
      );
    }

    return data;
  }

  async login({ onCode } = {}) {
    const device = await this.requestDeviceCode();
    if (onCode) onCode(device);

    const intervalMs = Math.max(3, Number(device.interval) || 5) * 1000;
    const deadline = Date.now() + (Number(device.expires_in) || 900) * 1000;

    while (Date.now() < deadline) {
      await sleep(intervalMs);

      const { response, data } = await this.postForm(
        `${AUTHORITY}/${this.tenantId}/oauth2/v2.0/token`,
        {
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          client_id: this.clientId,
          device_code: device.device_code,
        },
      );

      if (response.ok) {
        return this.save(normalizeTokens(data, this.tokens, this.scopes));
      }

      switch (data.error) {
        case "authorization_pending":
          break;
        case "slow_down":
          await sleep(5000);
          break;
        case "expired_token":
          throw new Error("El código caducó. Vuelve a ejecutar el login.");
        case "authorization_declined":
          throw new Error("Cancelaste el inicio de sesión en Microsoft.");
        default:
          throw new Error(
            `No se pudo completar el login: ${
              data.error_description || data.error || response.status
            }`,
          );
      }
    }

    throw new Error("El código caducó. Vuelve a ejecutar el login.");
  }

  async refresh() {
    if (!this.tokens) await this.load();
    if (!this.tokens?.refresh_token) {
      throw new Error("No hay sesión guardada. Ejecuta: node scripts/login.mjs");
    }

    const { response, data } = await this.postForm(
      `${AUTHORITY}/${this.tenantId}/oauth2/v2.0/token`,
      {
        grant_type: "refresh_token",
        client_id: this.clientId,
        refresh_token: this.tokens.refresh_token,
        scope: this.scopes,
      },
    );

    if (!response.ok) {
      throw new Error(
        `No se pudo renovar la sesión: ${
          data.error_description || data.error || response.status
        }. Vuelve a ejecutar el login.`,
      );
    }

    return this.save(normalizeTokens(data, this.tokens, this.scopes));
  }

  async getAccessToken() {
    if (!this.tokens) await this.load();

    const expiresAt = Number(this.tokens?.expires_at || 0);
    if (this.tokens?.access_token && expiresAt - 60_000 > Date.now()) {
      return this.tokens.access_token;
    }

    const refreshed = await this.refresh();
    return refreshed.access_token;
  }

  async graph(pathname, options = {}) {
    const url = pathname.startsWith("http") ? pathname : `${GRAPH}${pathname}`;

    const call = async (bearer) =>
      fetch(url, {
        ...options,
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          ...(options.headers || {}),
        },
      });

    let token = await this.getAccessToken();
    let response = await call(token);

    if (response.status === 401) {
      const refreshed = await this.refresh();
      response = await call(refreshed.access_token);
    }

    return response;
  }
}

function normalizeTokens(data, previous, scopes) {
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || previous?.refresh_token,
    token_type: data.token_type || "Bearer",
    scope: data.scope || scopes,
    expires_at: Date.now() + Math.max(0, Number(data.expires_in) || 3600) * 1000,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
