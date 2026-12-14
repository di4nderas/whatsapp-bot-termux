const $ = (id) => document.getElementById(id);

const PHOTO_HEADERS = [
  "Lote",
  "Fecha",
  "Hora",
  "Grupo",
  "Persona",
  "Cantidad",
  "Fotos",
  "Vista previa",
  "Última actualización",
];

const RESGUARDO_HEADERS = [
  "Reporte",
  "Servicio",
  "Secuencia",
  "Fase",
  "Estado",
  "Fecha",
  "Hora",
  "Grupo",
  "Remitente",
  "Cuenta",
  "Placa",
  "Cabinero",
  "Libre",
  "Copiloto",
  "Origen",
  "Destino",
  "Tipo",
  "Total puntos",
  "Texto completo",
  "Cantidad",
  "Fotos",
  "Vista previa",
  "IA",
  "Última actualización",
];

const WEEKDAY_LABELS = [
  { value: 1, label: "L" },
  { value: 2, label: "M" },
  { value: 3, label: "X" },
  { value: 4, label: "J" },
  { value: 5, label: "V" },
  { value: 6, label: "S" },
  { value: 0, label: "D" },
];

const SCHEDULED_STATUS = {
  pendiente: { text: "Pendiente", cls: "warn" },
  enviado: { text: "Enviado", cls: "ok" },
  cancelado: { text: "Cancelado", cls: "" },
  expirado: { text: "Expirado", cls: "" },
  fallido: { text: "Fallido", cls: "bad" },
};

const ATTACHMENT_LIMITS = {
  image: 5 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
};

const state = {
  app: null,
  config: null,
  bot: null,
  chats: [],
  groups: [],
  updates: null,
  lastUpdate: null,
  activeChat: null,
  editingRule: null,
  mentionKnowledge: [],
  linkMode: "qr",
  pairingLoading: false,
  previewUrl: null,
  security: { enabled: false },
  bootedAt: null,
  activity: { items: [], summary: null, filter: "all", paused: false },
};

const ACTIVITY_FILTERS = [
  { id: "all", label: "Todo" },
  { id: "messages", label: "Mensajes" },
  { id: "photos", label: "Fotos" },
  { id: "resguardos", label: "Resguardos" },
  { id: "system", label: "Sistema" },
  { id: "alerts", label: "Alertas" },
];

const ACTIVITY_TYPES = {
  messages: ["whatsapp", "rules", "ai", "reply"],
  photos: ["photo"],
  resguardos: ["resguardo"],
  system: ["scheduled", "connection", "system", "asistencia"],
};

const ACTIVITY_LEVEL_CODE = {
  info: "INFO",
  ok: "OK",
  warn: "WARN",
  error: "ERR",
};

const ACTIVITY_TYPE_CODE = {
  whatsapp: "msg",
  rules: "rule",
  ai: "ai",
  reply: "send",
  photo: "pic",
  resguardo: "res",
  scheduled: "cron",
  connection: "link",
  system: "sys",
  asistencia: "asi",
};

let stepupPromise = null;
let stepupResolve = null;
let stepupReject = null;

const STATUS = {
  idle: { text: "Sin iniciar", cls: "idle" },
  connecting: { text: "Conectando…", cls: "warn" },
  qr: { text: "Escanea el QR", cls: "warn" },
  pairing: { text: "Esperando código", cls: "warn" },
  connected: { text: "Conectado", cls: "ok" },
  reconnecting: { text: "Reconectando…", cls: "warn" },
  disconnected: { text: "Desconectado", cls: "idle" },
  logged_out: { text: "Desvinculado", cls: "bad" },
  failed: { text: "Error", cls: "bad" },
  conflict: { text: "Conflicto", cls: "bad" },
};

let toastTimer = null;

function toast(message, type = "") {
  const element = $("toast");
  element.textContent = message;
  element.className = `toast ${type}`;
  element.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.add("hidden"), 4200);
}

async function api(path, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const cleanPath = String(path).split("?")[0];
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(method);
  const authPath = cleanPath.startsWith("/api/auth/");

  let requestOptions = options;
  if (isWrite && state.security.enabled && !authPath) {
    // Sin PIN correcto no se envía la petición: el cambio no se guarda.
    const token = await promptStepupPin();
    requestOptions = {
      ...options,
      headers: { ...(options.headers || {}), "X-Stepup-Token": token },
    };
  }

  let response;
  try {
    response = await fetch(path, {
      ...requestOptions,
      headers: { "Content-Type": "application/json", ...(requestOptions.headers || {}) },
    });
  } catch {
    throw new Error(
      "No se pudo conectar con el bot. Comprueba que sigue encendido y recarga la página.",
    );
  }
  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = raw;
  }
  if (!response.ok) {
    throw new Error(
      data && typeof data === "object" ? data.error || `Error ${response.status}` : `Error ${response.status}`,
    );
  }
  return data;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTime(value) {
  const number = Number(value);
  if (!number) return "";
  const date = new Date(number > 1e12 ? number : number * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();
  return sameDay
    ? date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit" });
}

function formatClock(iso) {
  const date = iso ? new Date(iso) : new Date();
  return date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function lines(value) {
  return String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function statusDescription(bot) {
  switch (bot.status) {
    case "idle":
      return "Vincula tu WhatsApp para empezar.";
    case "connecting":
      return "Abriendo la conexión con WhatsApp…";
    case "qr":
      return "El QR se renueva solo cada minuto. Escanéalo desde el teléfono.";
    case "pairing":
      return "Código generado. Escríbelo en el teléfono: WhatsApp → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono.";
    case "connected":
      return `Conectado${bot.me?.number ? ` como ${bot.me.number}` : ""}.`;
    case "reconnecting":
      return "Se perdió la conexión; el bot reintenta automáticamente.";
    case "logged_out":
      return "La sesión se cerró desde el teléfono. Vuelve a vincular.";
    case "failed":
      return "WhatsApp rechazó la conexión. Revisa el registro.";
    case "conflict":
      return "La sesión se abrió en otro dispositivo.";
    case "disconnected":
      return "El bot está detenido.";
    default:
      return bot.status;
  }
}

function applyBotState(bot) {
  const wasPairing = state.bot?.status === "pairing" || Boolean(state.bot?.pairingCode);
  state.bot = bot;
  if (bot.pairingCode) state.linkMode = "pairing";
  // Si el intento por código se perdió y volvió el QR, mostramos el QR.
  if (wasPairing && !bot.pairingCode && bot.status === "qr") state.linkMode = "qr";

  const info = STATUS[bot.status] || { text: bot.status, cls: "idle" };

  const topbarDot = $("topbarDot");
  if (topbarDot) topbarDot.className = `topbar-dot ${info.cls}`;

  $("statusBadge").textContent = info.text;
  $("statusBadge").className = `badge ${info.cls}`;

  $("statusText").textContent = bot.pairingError || bot.error || statusDescription(bot);

  const account = $("accountLine");
  if (bot.me && (bot.me.number || bot.me.name)) {
    account.textContent = [bot.me.number, bot.me.name].filter(Boolean).join(" · ");
    account.classList.remove("hidden");
  } else {
    account.classList.add("hidden");
  }

  const showQr =
    Boolean(bot.qr) &&
    state.linkMode === "qr" &&
    bot.status !== "connected" &&
    bot.status !== "pairing";
  $("qrBox").classList.toggle("hidden", !showQr);
  if (showQr && $("qrImage").src !== bot.qr) {
    $("qrImage").src = bot.qr;
  }

  const showPairingCard = state.linkMode === "pairing" && bot.status !== "connected";
  $("pairingCard").classList.toggle("hidden", !showPairingCard);

  const showPairing = Boolean(bot.pairingCode);
  $("pairingBox").classList.toggle("hidden", !showPairing);
  $("pairingHelp").classList.toggle("hidden", !showPairing);
  $("btnRequestPairing").disabled = state.pairingLoading;
  $("btnRequestPairing").textContent = state.pairingLoading
    ? "Generando código…"
    : showPairing
      ? "Pedir otro código"
      : "Pedir código";
  if (showPairing) {
    $("pairingCode").textContent = bot.pairingCode;
  }

  const phoneLine = $("pairingPhoneLine");
  if (showPairing && bot.pairingPhone) {
    phoneLine.textContent = `Número a vincular: +${bot.pairingPhone}`;
    phoneLine.classList.remove("hidden");
  } else {
    phoneLine.classList.add("hidden");
  }

  const active = ["connecting", "qr", "pairing", "connected", "reconnecting"].includes(bot.status);
  $("linkModeActions").classList.toggle("hidden", bot.status === "connected");
  $("btnShowQr").disabled = bot.status === "connected";
  $("btnShowPairing").disabled = bot.status === "connected";
  $("btnDisconnect").disabled = !active;
  // Siempre disponible: también sirve para borrar restos de un intento fallido.
  $("btnLogout").disabled = false;

  $("statsGrid").innerHTML = [
    ["Recibidos", bot.stats?.received ?? 0],
    ["Enviados", bot.stats?.sent ?? 0],
    ["Reglas", bot.stats?.ruleReplies ?? 0],
    ["IA", bot.stats?.aiReplies ?? 0],
    ["Errores", bot.stats?.errors ?? 0],
    ["Chats", state.chats.length],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`,
    )
    .join("");

  renderPhotosStatus(bot.photos);
  renderResguardoStatus(bot.resguardos);
  renderAsistenciaStatus(bot.asistencia);
  renderPipeline(bot);
  renderOverview(bot);
  renderUptime();
}

function setLinkMode(mode) {
  state.linkMode = mode;
  if (state.bot) applyBotState(state.bot);
  if (mode === "pairing") {
    setTimeout(() => $("pairingPhone").focus(), 60);
  }
}

async function showQrMode() {
  const status = state.bot?.status;
  setLinkMode("qr");

  if (status === "connected") return;
  if (status === "qr" && state.bot?.qr) return;

  try {
    const data = await api("/api/qr", { method: "POST", body: "{}" });
    applyBotState(data.bot);
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderConfig() {
  const config = state.config;
  if (!config) return;

  $("autoReplyEnabled").checked = Boolean(config.autoReply?.enabled);
  $("autoReplyText").value = config.autoReply?.text || "";

  $("replyToDirect").checked = Boolean(config.channel?.replyToDirect);
  $("replyToGroups").checked = Boolean(config.channel?.replyToGroups);
  $("groupsRequireMention").checked = Boolean(config.channel?.groupsRequireMention);
  $("debounceMs").value = config.channel?.debounceMs ?? 1200;
  $("typingIndicator").checked = Boolean(config.channel?.typingIndicator);
  $("quietEnabled").checked = Boolean(config.channel?.quietHours?.enabled);
  $("quietStart").value = config.channel?.quietHours?.start || "23:00";
  $("quietEnd").value = config.channel?.quietHours?.end || "08:00";

  $("allowedChats").value = (config.access?.allowedChats || []).join("\n");
  $("blockedChats").value = (config.access?.blockedChats || []).join("\n");
  $("humanModeChats").value = (config.access?.humanModeChats || []).join("\n");

  $("updatesAutoCheck").checked = config.updates?.autoCheck !== false;
  $("updatesInterval").value = config.updates?.checkIntervalHours ?? 6;
  $("schedulerCountry").value = config.scheduler?.countryCode ?? "51";

  $("aiEnabled").checked = Boolean(config.ai?.enabled);
  $("aiBaseUrl").value = config.ai?.baseUrl || "http://127.0.0.1:11434";
  $("aiModel").value = config.ai?.model || "qwen3:8b";
  $("aiSystemPrompt").value = config.ai?.systemPrompt || "";
  $("aiTemperature").value = config.ai?.temperature ?? 0.6;
  $("aiMaxTokens").value = config.ai?.maxTokens ?? 220;
  $("aiContextTokens").value = config.ai?.contextTokens ?? 4096;
  $("aiContextMessages").value = config.ai?.contextMessages ?? 8;
  $("aiTimeoutMs").value = config.ai?.timeoutMs ?? 45000;
  $("aiOnlyWhenNoRule").checked = config.ai?.onlyWhenNoRule !== false;

  $("mentionAiEnabled").checked = Boolean(config.aiMentions?.enabled);
  $("mentionAiUseHistory").checked = config.aiMentions?.useHistory !== false;
  $("mentionAiUseKnowledge").checked = config.aiMentions?.useKnowledge !== false;
  $("mentionAiUseWeb").checked = config.aiMentions?.useWeb !== false;
  $("mentionAiCiteSources").checked = config.aiMentions?.citeSources !== false;
  $("mentionAiHistoryMessages").value = config.aiMentions?.historyMessages ?? 40;
  state.mentionKnowledge = (config.groupKnowledge || []).map((item) => ({ ...item }));
  renderMentionKnowledge();
  const mentionBadge = $("mentionAiBadge");
  if (mentionBadge) {
    mentionBadge.textContent = config.aiMentions?.enabled ? "Activo" : "Apagado";
    mentionBadge.className = `badge ${config.aiMentions?.enabled ? "ok" : ""}`;
  }

  $("photosEnabled").checked = Boolean(config.photos?.enabled);
  $("photosGroup").value = config.photos?.group || "";
  $("photosBatchMinutes").value = config.photos?.batchMinutes ?? 3;
  $("photosIncludeCaption").checked = config.photos?.includeCaption !== false;
  $("photosTelegramToken").value = config.photos?.telegramToken || "";
  $("photosTelegramChatId").value = config.photos?.telegramChatId || "";
  $("photosSheetId").value = config.photos?.sheetId || "";
  $("photosSheetName").value = config.photos?.sheetName || "Fotos";
  $("photosWebhookUrl").value = config.photos?.webhookUrl || "";
  $("photosWebhookSecret").value = config.photos?.webhookSecret || "";
  $("photosShowToken").checked = false;
  $("photosTelegramToken").type = "password";

  $("resguardosEnabled").checked = Boolean(config.resguardos?.enabled);
  $("resguardosGroup").value = config.resguardos?.group || "";
  $("resguardosWindowMinutes").value = config.resguardos?.windowMinutes ?? 240;
  $("resguardosTelegramToken").value = config.resguardos?.telegramToken || "";
  $("resguardosTelegramChatId").value = config.resguardos?.telegramChatId || "";
  $("resguardosSheetId").value = config.resguardos?.sheetId || "";
  $("resguardosSheetName").value = config.resguardos?.sheetName || "Resguardos";
  $("resguardosWebhookUrl").value = config.resguardos?.webhookUrl || "";
  $("resguardosWebhookSecret").value = config.resguardos?.webhookSecret || "";
  $("resguardosShowToken").checked = false;
  $("resguardosTelegramToken").type = "password";
  $("resguardosGoogleAiEnabled").checked = Boolean(config.resguardos?.googleAiEnabled);
  $("resguardosGoogleApiKey").value = config.resguardos?.googleApiKey || "";
  $("resguardosGoogleModel").value = config.resguardos?.googleModel || "gemini-3.5-flash-lite";
  $("resguardosShowGoogleKey").checked = false;
  $("resguardosGoogleApiKey").type = "password";

  $("asistenciaEnabled").checked = Boolean(config.asistencia?.enabled);
  $("asistenciaNumbers").value = config.asistencia?.numbers || "";
  $("asistenciaWindowMinutes").value = config.asistencia?.windowMinutes ?? 30;
  $("asistenciaAiContingency").checked = config.asistencia?.aiContingency !== false;
  $("asistenciaTelegramToken").value = config.asistencia?.telegramToken || "";
  $("asistenciaTelegramChatId").value = config.asistencia?.telegramChatId || "";
  $("asistenciaSheetId").value = config.asistencia?.sheetId || "";
  $("asistenciaSheetName").value = config.asistencia?.sheetName || "Asistencia";
  $("asistenciaWebhookUrl").value = config.asistencia?.webhookUrl || "";
  $("asistenciaWebhookSecret").value = config.asistencia?.webhookSecret || "";
  $("asistenciaShowToken").checked = false;
  $("asistenciaTelegramToken").type = "password";

  renderPhotoHeaders();
  renderRules();
  renderLastUpdate();
}

function collectAi() {
  return {
    ...(state.config?.ai || {}),
    enabled: $("aiEnabled").checked,
    baseUrl: $("aiBaseUrl").value.trim() || "http://127.0.0.1:11434",
    model: $("aiModel").value.trim() || "qwen3:8b",
    systemPrompt: $("aiSystemPrompt").value,
    temperature: Number($("aiTemperature").value) || 0,
    maxTokens: Number($("aiMaxTokens").value) || 220,
    contextTokens: Number($("aiContextTokens").value) || 4096,
    contextMessages: Number($("aiContextMessages").value) || 0,
    timeoutMs: Number($("aiTimeoutMs").value) || 45000,
    onlyWhenNoRule: $("aiOnlyWhenNoRule").checked,
  };
}

function collectConfig() {
  const base = state.config || {};
  return {
    ...base,
    autoReply: {
      enabled: $("autoReplyEnabled").checked,
      text: $("autoReplyText").value,
    },
    channel: {
      ...(base.channel || {}),
      replyToDirect: $("replyToDirect").checked,
      replyToGroups: $("replyToGroups").checked,
      groupsRequireMention: $("groupsRequireMention").checked,
      debounceMs: Number($("debounceMs").value) || 0,
      typingIndicator: $("typingIndicator").checked,
      quietHours: {
        enabled: $("quietEnabled").checked,
        start: $("quietStart").value || "23:00",
        end: $("quietEnd").value || "08:00",
      },
    },
    access: {
      allowedChats: lines($("allowedChats").value),
      blockedChats: lines($("blockedChats").value),
      humanModeChats: lines($("humanModeChats").value),
    },
    updates: {
      autoCheck: $("updatesAutoCheck").checked,
      checkIntervalHours: Number($("updatesInterval").value) || 6,
    },
    scheduler: {
      ...(base.scheduler || {}),
      countryCode: $("schedulerCountry").value.replace(/\D/g, "").slice(0, 4),
    },
    ai: collectAi(),
    aiMentions: {
      ...(base.aiMentions || {}),
      enabled: $("mentionAiEnabled").checked,
      useHistory: $("mentionAiUseHistory").checked,
      historyMessages: Number($("mentionAiHistoryMessages").value) || 40,
      useKnowledge: $("mentionAiUseKnowledge").checked,
      useWeb: $("mentionAiUseWeb").checked,
      citeSources: $("mentionAiCiteSources").checked,
    },
    groupKnowledge: (state.mentionKnowledge || []).map((item) => ({
      jid: item.jid || "",
      label: item.label || "",
      text: item.text || "",
    })),
    photos: {
      ...(base.photos || {}),
      enabled: $("photosEnabled").checked,
      group: $("photosGroup").value.trim(),
      batchMinutes: Number($("photosBatchMinutes").value) || 3,
      includeCaption: $("photosIncludeCaption").checked,
      telegramToken: $("photosTelegramToken").value.trim(),
      telegramChatId: $("photosTelegramChatId").value.trim(),
      sheetId: $("photosSheetId").value.trim(),
      sheetName: $("photosSheetName").value.trim() || "Fotos",
      webhookUrl: $("photosWebhookUrl").value.trim(),
      webhookSecret: $("photosWebhookSecret").value.trim(),
    },
    resguardos: {
      ...(base.resguardos || {}),
      enabled: $("resguardosEnabled").checked,
      group: $("resguardosGroup").value.trim(),
      windowMinutes: Number($("resguardosWindowMinutes").value) || 240,
      telegramToken: $("resguardosTelegramToken").value.trim(),
      telegramChatId: $("resguardosTelegramChatId").value.trim(),
      sheetId: $("resguardosSheetId").value.trim(),
      sheetName: $("resguardosSheetName").value.trim() || "Resguardos",
      webhookUrl: $("resguardosWebhookUrl").value.trim(),
      webhookSecret: $("resguardosWebhookSecret").value.trim(),
      googleAiEnabled: $("resguardosGoogleAiEnabled").checked,
      googleApiKey: $("resguardosGoogleApiKey").value.trim(),
      googleModel: $("resguardosGoogleModel").value.trim() || "gemini-3.5-flash-lite",
    },
    asistencia: {
      ...(base.asistencia || {}),
      enabled: $("asistenciaEnabled").checked,
      numbers: $("asistenciaNumbers").value,
      windowMinutes: Number($("asistenciaWindowMinutes").value) || 30,
      aiContingency: $("asistenciaAiContingency").checked,
      telegramToken: $("asistenciaTelegramToken").value.trim(),
      telegramChatId: $("asistenciaTelegramChatId").value.trim(),
      sheetId: $("asistenciaSheetId").value.trim(),
      sheetName: $("asistenciaSheetName").value.trim() || "Asistencia",
      webhookUrl: $("asistenciaWebhookUrl").value.trim(),
      webhookSecret: $("asistenciaWebhookSecret").value.trim(),
    },
  };
}

async function saveConfig(message = "Guardado") {
  const data = await api("/api/config", {
    method: "PUT",
    body: JSON.stringify({ config: collectConfig() }),
  });
  state.config = data.config;
  renderConfig();
  toast(message, "ok");
}

function promptStepupPin() {
  if (stepupPromise) return stepupPromise;
  const modal = $("pinModal");
  const input = $("pinStepup");
  const error = $("pinStepupError");
  if (!modal || !input) {
    return Promise.reject(new Error("Introduce el PIN para guardar el cambio."));
  }
  input.value = "";
  if (error) error.textContent = "";
  modal.classList.remove("hidden");
  stepupPromise = new Promise((resolve, reject) => {
    stepupResolve = resolve;
    stepupReject = reject;
  });
  setTimeout(() => input.focus(), 50);
  return stepupPromise;
}

function closeStepupPin() {
  $("pinModal")?.classList.add("hidden");
  stepupResolve = null;
  stepupReject = null;
  stepupPromise = null;
}

function cancelStepupPin() {
  const reject = stepupReject;
  closeStepupPin();
  reject?.(new Error("Cambio cancelado: no se ingresó el PIN."));
}

async function submitStepupPin() {
  const pin = pinValue("pinStepup");
  const error = $("pinStepupError");
  const input = $("pinStepup");
  if (!/^\d{4}$/.test(pin)) {
    if (error) error.textContent = "El PIN debe tener 4 dígitos";
    input?.focus();
    return;
  }

  let response;
  try {
    response = await fetch("/api/auth/stepup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
  } catch {
    if (error) error.textContent = "No se pudo conectar con el bot";
    return;
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (error) error.textContent = data.error || "PIN incorrecto";
    if (input) input.value = "";
    input?.focus();
    return;
  }

  const resolve = stepupResolve;
  closeStepupPin();
  resolve?.(data.token || null);
}

function applySecurity(status) {
  state.security = {
    enabled: Boolean(status?.enabled),
  };
  const badge = $("pinBadge");
  if (badge) {
    badge.textContent = state.security.enabled ? "Activo" : "Sin PIN";
    badge.className = `badge ${state.security.enabled ? "ok" : ""}`;
  }
  $("pinCurrentBox")?.classList.toggle("hidden", !state.security.enabled);
  $("btnRemovePin")?.classList.toggle("hidden", !state.security.enabled);
  if ($("pinCurrent")) $("pinCurrent").value = "";
  if ($("pinNew")) $("pinNew").value = "";
  if ($("pinRepeat")) $("pinRepeat").value = "";
}

async function refreshSecurity() {
  try {
    applySecurity(await api("/api/auth/estado"));
  } catch {
    /* si falla, se deja como está */
  }
}

function pinValue(id) {
  return $(id).value.replace(/\D/g, "").slice(0, 4);
}

async function savePin() {
  const enabled = Boolean(state.security?.enabled);
  const currentPin = enabled ? pinValue("pinCurrent") : "";
  const newPin = pinValue("pinNew");
  const repeat = pinValue("pinRepeat");

  if (!/^\d{4}$/.test(newPin)) {
    toast("El PIN debe tener 4 dígitos", "error");
    return;
  }
  if (newPin !== repeat) {
    toast("Los PIN no coinciden", "error");
    return;
  }
  if (enabled && !/^\d{4}$/.test(currentPin)) {
    toast("Escribe el PIN actual", "error");
    return;
  }

  try {
    await api("/api/auth/pin", {
      method: "POST",
      body: JSON.stringify({ currentPin, newPin }),
    });
    toast(enabled ? "PIN actualizado" : "PIN activado", "ok");
    await refreshSecurity();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function removePin() {
  const currentPin = pinValue("pinCurrent");
  if (!/^\d{4}$/.test(currentPin)) {
    toast("Escribe el PIN actual para quitarlo", "error");
    return;
  }
  if (!confirm("¿Quitar el PIN? La interfaz quedará accesible sin contraseña.")) return;
  try {
    await api("/api/auth/pin/remove", {
      method: "POST",
      body: JSON.stringify({ currentPin }),
    });
    toast("PIN desactivado", "ok");
    await refreshSecurity();
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderRules() {
  const list = $("ruleList");
  const rules = state.config?.rules || [];
  list.innerHTML = "";

  if (!rules.length) {
    list.innerHTML = '<div class="empty">No hay reglas todavía.</div>';
    return;
  }

  for (const rule of rules) {
    const element = document.createElement("div");
    element.className = "rule";
    element.innerHTML = `
      <label class="check">
        <input type="checkbox" data-action="toggle" data-id="${escapeHtml(rule.id)}" ${
          rule.enabled ? "checked" : ""
        } />
      </label>
      <div class="body">
        <div class="title">${escapeHtml(rule.pattern || "(cualquier mensaje)")}
          <span class="muted">· ${escapeHtml(rule.match)}</span></div>
        <div class="preview">${escapeHtml(rule.response)}</div>
        <div class="preview muted">Prioridad ${escapeHtml(rule.priority)}</div>
      </div>
      <div class="actions">
        <button class="btn small" type="button" data-action="edit" data-id="${escapeHtml(rule.id)}">Editar</button>
        <button class="btn small danger" type="button" data-action="delete" data-id="${escapeHtml(rule.id)}">Borrar</button>
      </div>`;
    list.appendChild(element);
  }
}

function resetRuleForm() {
  state.editingRule = null;
  $("ruleEditorTitle").textContent = "Nueva regla";
  $("ruleMatch").value = "contains";
  $("rulePattern").value = "";
  $("ruleResponse").value = "";
  $("rulePriority").value = "100";
  $("ruleEnabled").checked = true;
}

function editRule(id) {
  const rule = (state.config?.rules || []).find((item) => item.id === id);
  if (!rule) return;
  state.editingRule = id;
  $("ruleEditorTitle").textContent = "Editar regla";
  $("ruleMatch").value = rule.match;
  $("rulePattern").value = rule.pattern;
  $("ruleResponse").value = rule.response;
  $("rulePriority").value = String(rule.priority);
  $("ruleEnabled").checked = Boolean(rule.enabled);
  $("ruleEditorCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function loadChats() {
  const data = await api("/api/chats");
  state.chats = data.chats || [];
  renderChats();
  if (state.bot) applyBotState(state.bot);
}

function renderChats() {
  const list = $("chatList");
  list.innerHTML = "";
  renderScheduledGroups();
  if (!state.chats.length) {
    list.innerHTML =
      '<div class="empty">Aún no hay conversaciones. Escribe a un número abajo.</div>';
    return;
  }

  for (const chat of state.chats) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-row";
    button.innerHTML = `
      <div class="meta">
        <strong>${escapeHtml(chat.name || chat.phone || chat.id)}</strong>
        <small>${escapeHtml(chat.lastMessage || chat.id)}</small>
      </div>
      <span class="when">${escapeHtml(formatTime(chat.lastTimestamp))}</span>`;
    button.addEventListener("click", () => openChat(chat));
    list.appendChild(button);
  }
}

function renderPhotoHeaders() {
  const box = $("photosHeaders");
  if (!box) return;
  box.innerHTML = PHOTO_HEADERS.map(
    (header, index) =>
      `<span class="photo-header"><b>${index + 1}</b>${escapeHtml(header)}</span>`,
  ).join("");
}

function renderPhotosStatus(photos) {
  const badge = $("photosBadge");
  if (!badge) return;

  const enabled = Boolean(photos?.enabled);
  badge.textContent = enabled ? "Activo" : "Apagado";
  badge.className = `badge ${enabled ? "ok" : ""}`;

  const stats = photos?.stats || {};
  const batches = photos?.batches || [];
  $("photosStatus").innerHTML = [
    ["Fotos subidas", stats.uploaded ?? 0],
    ["Pendientes", stats.pending ?? 0],
    ["Lotes abiertos", batches.length],
    ["Errores", stats.failed ?? 0],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`,
    )
    .join("");

  const list = $("photosBatchList");
  if (!batches.length) {
    list.innerHTML = '<p class="muted small">No hay lotes abiertos.</p>';
    return;
  }
  list.innerHTML = batches
    .map(
      (batch) =>
        `<div class="photo-batch">
          <strong>${escapeHtml(batch.sender)}</strong>
          <small>${escapeHtml(batch.group)} · ${escapeHtml(batch.count)} foto(s)${
            batch.dirty ? " · pendiente" : ""
          }</small>
        </div>`,
    )
    .join("");
}

function renderResguardoStatus(resguardos) {
  const badge = $("resguardosBadge");
  if (!badge) return;

  const enabled = Boolean(resguardos?.enabled);
  badge.textContent = enabled ? "Activo" : "Apagado";
  badge.className = `badge ${enabled ? "ok" : ""}`;

  const stats = resguardos?.stats || {};
  const services = resguardos?.services || [];
  $("resguardosStatus").innerHTML = [
    ["Fotos subidas", stats.photosUploaded ?? 0],
    ["Servicios abiertos", stats.openServices ?? 0],
    ["Puntos/hitos", stats.hitos ?? 0],
    ["Pendientes", stats.pending ?? 0],
    ["Errores IA", stats.aiErrors ?? 0],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`,
    )
    .join("");

  const list = $("resguardosList");
  if (!list) return;
  if (!services.length) {
    list.innerHTML = '<p class="muted small">No hay servicios de resguardo abiertos.</p>';
    return;
  }
  list.innerHTML = services
    .map((service) => {
      const hitos = (service.hitos || [])
        .map((hito) => `${escapeHtml(hito.phase)}${hito.destino ? ` · ${escapeHtml(hito.destino)}` : ""} (${hito.count} foto${hito.count === 1 ? "" : "s"})`)
        .join("<br>");
      return `<div class="photo-batch">
        <strong>${escapeHtml(service.sender)}</strong>
        <small>${escapeHtml(service.group)} · ${escapeHtml(service.placa || service.cuenta || "")} · ${escapeHtml(service.status)}</small>
        <small>${hitos || "Sin puntos todavía"}</small>
      </div>`;
    })
    .join("");
}

function renderAsistenciaStatus(asistencia) {
  const badge = $("asistenciaBadge");
  if (!badge) return;

  const enabled = Boolean(asistencia?.enabled);
  badge.textContent = enabled ? "Activo" : "Apagado";
  badge.className = `badge ${enabled ? "ok" : ""}`;

  const stats = asistencia?.stats || {};
  const records = asistencia?.records || [];
  $("asistenciaStatus").innerHTML = [
    ["Registros hoy", stats.records ?? 0],
    ["Entradas", stats.entries ?? 0],
    ["Fotos", stats.photos ?? 0],
    ["Pendientes", stats.pending ?? 0],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`,
    )
    .join("");

  const list = $("asistenciaList");
  if (!list) return;
  if (!records.length) {
    list.innerHTML = '<p class="muted small">Sin registros de asistencia hoy.</p>';
    return;
  }
  const hora = (iso) =>
    iso ? new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : "—";
  list.innerHTML = records
    .map(
      (record) =>
        `<div class="photo-batch">
          <strong>${escapeHtml(record.sender || "—")}</strong>
          <small>+${escapeHtml(maskPhoneUi(record.number))} · entrada ${hora(record.entryAt)}</small>
          <small>${record.photos} foto(s)${record.location ? " · ubicación" : ""}${record.dirty ? " · pendiente" : ""}</small>
        </div>`,
    )
    .join("");
}

async function flushAsistencia() {
  try {
    const data = await api("/api/asistencia/flush", { method: "POST", body: "{}" });
    if (state.bot) state.bot.asistencia = data.asistencia;
    renderAsistenciaStatus(data.asistencia);
    toast("Pendientes de asistencia enviados", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function testAsistenciaTelegram() {
  const output = $("asistenciaTelegramResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/asistencia/test-telegram", { method: "POST", body: "{}" });
    output.textContent = `✅ Telegram respondió. Chat: ${data.telegram?.chat?.title || data.telegram?.chat?.id || "—"}`;
    toast("Telegram de asistencia funciona", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

async function testAsistenciaWebhook() {
  const output = $("asistenciaWebhookResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/asistencia/test-webhook", { method: "POST", body: "{}" });
    output.textContent = `✅ Webhook de Asistencia conectado.\n${JSON.stringify(data.webhook, null, 2)}`;
    toast("Webhook de asistencia conectado", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

async function detectAsistenciaTelegramChats() {
  const box = $("asistenciaTelegramChats");
  box.innerHTML = '<p class="muted small">Consultando Telegram…</p>';
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/asistencia/telegram-chats");
    const chats = data.chats || [];
    if (!chats.length) {
      box.innerHTML =
        '<p class="muted small">No hay chats recientes. Escribe o publica algo en el destino y vuelve a intentar.</p>';
      return;
    }
    box.innerHTML = chats
      .map(
        (chat) => `<button class="photo-chat" type="button" data-id="${escapeHtml(
          chat.id,
        )}"><strong>${escapeHtml(chat.title || chat.id)}</strong><small>${escapeHtml(
          chat.id,
        )} · ${escapeHtml(chat.type)}</small></button>`,
      )
      .join("");
    for (const button of box.querySelectorAll("button[data-id]")) {
      button.addEventListener("click", () => {
        $("asistenciaTelegramChatId").value = button.dataset.id;
        toast("Destino de Telegram seleccionado", "ok");
      });
    }
  } catch (error) {
    box.innerHTML = "";
    toast(error.message, "error");
  }
}

function generateAsistenciaSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const secret = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  $("asistenciaWebhookSecret").value = secret;
  toast("Clave generada. Cópiala también en el Apps Script de Asistencia.", "ok");
}

function formatAsistenciaDiagnostico(data) {
  const hoy = data?.hoy || {};
  const lines = [
    `Día ${data?.dia || "—"}`,
    `Entradas: ${hoy.entradas ?? 0} · Salidas: ${hoy.salidas ?? 0} · Fotos: ${hoy.fotos ?? 0} · Ubicaciones: ${hoy.ubicaciones ?? 0}`,
    `Sin clasificar: ${hoy.sinClasificar ?? 0} · Fallidas: ${hoy.fallidas ?? 0} · Pendientes: ${hoy.pendientes ?? 0}`,
    `IA: ${data?.ia?.enabled ? "sí" : "no"} · llamadas ${data?.ia?.calls ?? 0} · errores ${data?.ia?.errors ?? 0}`,
  ];
  const ultimos = (data?.ultimos || []).slice(0, 15);
  if (ultimos.length) {
    lines.push("", "Últimos movimientos:");
    for (const item of ultimos) {
      const hora = new Date(item.at).toLocaleTimeString();
      lines.push(`${hora} ${item.state}${item.sender ? ` · ${item.sender}` : ""}${item.error ? ` · ${item.error}` : ""}`);
    }
  }
  return lines.join("\n");
}

async function showAsistenciaDiagnostico() {
  const box = $("asistenciaDiagnostico");
  if (!box) return;
  box.classList.remove("hidden");
  box.textContent = "Consultando…";
  try {
    const data = await api("/api/asistencia/diagnostico");
    box.textContent = formatAsistenciaDiagnostico(data);
  } catch (error) {
    box.textContent = `No se pudo obtener el diagnóstico: ${error.message}`;
  }
}

function formatAgo(iso) {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return "";
  const sec = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (sec < 45) return "ahora";
  const min = Math.floor(sec / 60);
  if (min < 60) return `hace ${min} min`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `hace ${hours} h`;
  return new Date(time).toLocaleDateString("es-ES", { day: "2-digit", month: "short" });
}

function maskPhoneUi(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length > 4 ? `${digits.slice(0, 2)}•••${digits.slice(-2)}` : "•••";
}

function formatUptime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days} d ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

function renderUptime() {
  const element = $("heroUptime");
  if (!element) return;
  const seconds = state.bootedAt
    ? Math.floor((Date.now() - state.bootedAt) / 1000)
    : state.app?.uptime || 0;
  element.textContent = `Activo ${formatUptime(seconds)}`;
}

function initMatrixBackground() {
  const canvas = $("matrixBg");
  const hero = canvas?.closest(".hero");
  if (!canvas || !hero) return;

  const context = canvas.getContext("2d");
  if (!context) return;

  const chars = "アイウエオカキクケコサシスセソタチツテト0123456789";
  const columnWidth = 18;
  const rowHeight = 17;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let drops = [];
  let width = 0;
  let height = 0;

  const newDrop = (startAtTop = false) => ({
    x: Math.floor(Math.random() * Math.max(1, Math.floor(width / columnWidth))) * columnWidth,
    y: startAtTop ? 0 : Math.random() * -height,
    speed: 0.35 + Math.random() * 0.85,
    length: 8 + Math.floor(Math.random() * 9),
  });

  const resize = () => {
    const rect = hero.getBoundingClientRect();
    width = Math.round(rect.width);
    height = Math.round(rect.height);
    if (!width || !height) return;
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    const columns = Math.max(1, Math.floor(width / columnWidth));
    drops = Array.from({ length: columns }, (_, index) => {
      const drop = newDrop();
      drop.x = index * columnWidth;
      drop.y = Math.random() * -height;
      return drop;
    });
  };

  const draw = () => {
    if (!width || !height) return;
    context.clearRect(0, 0, width, height);
    context.font = "13px var(--mono), monospace";
    context.textAlign = "center";

    for (const drop of drops) {
      for (let i = 0; i < drop.length; i += 1) {
        const y = drop.y - i * rowHeight;
        if (y < -rowHeight || y > height + rowHeight) continue;
        const head = i === 0;
        context.fillStyle = head
          ? "rgba(167, 243, 208, 0.9)"
          : `rgba(52, 211, 153, ${(0.44 * (1 - i / drop.length)).toFixed(3)})`;
        context.fillText(chars[Math.floor(Math.random() * chars.length)], drop.x + columnWidth / 2, y);
      }
      drop.y += drop.speed * rowHeight * 0.55;
      if (drop.y - drop.length * rowHeight > height) Object.assign(drop, newDrop(true));
    }
  };

  resize();
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(hero);
  } else {
    window.addEventListener("resize", resize);
  }

  if (reduced) {
    draw();
    return;
  }

  let lastDraw = 0;
  const loop = (time) => {
    if (!document.hidden && time - lastDraw >= 85) {
      if (!width || !height) resize();
      draw();
      lastDraw = time;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function activityMatches(item) {
  const filter = state.activity.filter;
  if (filter === "all") return true;
  if (filter === "alerts") return item.level === "warn" || item.level === "error";
  return (ACTIVITY_TYPES[filter] || []).includes(item.type);
}

function renderActivityFilters() {
  const box = $("activityFilters");
  if (!box) return;
  box.innerHTML = ACTIVITY_FILTERS.map(
    (filter) =>
      `<button type="button" class="filter-chip ${
        state.activity.filter === filter.id ? "active" : ""
      }" data-filter="${filter.id}">${filter.label}</button>`,
  ).join("");
}

function renderActivity() {
  const box = $("activityList");
  if (!box) return;
  renderActivityFilters();
  const items = state.activity.items.filter(activityMatches).slice(0, 120);
  const count = $("activityCount");
  if (count) count.textContent = `${items.length} línea${items.length === 1 ? "" : "s"}`;

  if (!items.length) {
    box.innerHTML = `<div class="term-empty"><span class="term-prompt">$</span> sin actividad todavía…<span class="term-cursor" aria-hidden="true"></span></div>`;
    return;
  }

  box.innerHTML = items
    .map((item) => {
      const when = new Date(item.at);
      const valid = !Number.isNaN(when.getTime());
      const time = valid
        ? `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(
            2,
            "0",
          )}:${String(when.getSeconds()).padStart(2, "0")}`
        : "--:--:--";
      const full = valid
        ? when.toLocaleString("es-ES", { dateStyle: "short", timeStyle: "medium" })
        : "";
      const level = ACTIVITY_LEVEL_CODE[item.level] || ACTIVITY_LEVEL_CODE.info;
      const type = ACTIVITY_TYPE_CODE[item.type] || ACTIVITY_TYPE_CODE.system;
      return `<div class="term-line ${escapeHtml(item.level)}">
        <span class="term-prompt" aria-hidden="true">$</span>
        <time class="term-time" datetime="${escapeHtml(item.at)}" title="${escapeHtml(full)}">${time}</time>
        <span class="term-level">${level}</span>
        <span class="term-type">${type}</span>
        <span class="term-msg"><b>${escapeHtml(item.title)}</b>${
          item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ""
        }</span>
      </div>`;
    })
    .join("");
}

function applyActivity(payload) {
  if (state.activity.paused) return;
  if (payload?.item) {
    const exists = state.activity.items.some((item) => item.id === payload.item.id);
    if (!exists) {
      state.activity.items.unshift(payload.item);
      if (state.activity.items.length > 400) state.activity.items.length = 400;
    }
  }
  if (payload?.summary) state.activity.summary = payload.summary;
  renderActivity();
  renderSparkline();
  renderOverview(state.bot);
}

async function loadActivity() {
  const data = await api("/api/activity?limit=300");
  state.activity.items = Array.isArray(data.items) ? data.items : [];
  state.activity.summary = data.summary || null;
  renderActivity();
  renderSparkline();
  renderOverview(state.bot);
}

function renderSparkline() {
  const box = $("sparkline");
  if (!box) return;
  const hourly = state.activity.summary?.hourly || [];
  if (!hourly.length) {
    box.innerHTML = "";
    return;
  }

  const width = 240;
  const height = 42;
  const gap = 3;
  const bar = (width - gap * (hourly.length - 1)) / hourly.length;
  const max = Math.max(1, ...hourly.map((entry) => entry.total));
  const bars = hourly
    .map((entry, index) => {
      const barHeight = Math.max(2, Math.round((entry.total / max) * (height - 4)));
      const x = index * (bar + gap);
      const y = height - barHeight;
      return `<rect class="bar ${max > 1 && entry.total === max ? "hot" : ""}" x="${x.toFixed(
        1,
      )}" y="${y}" width="${bar.toFixed(1)}" height="${barHeight}" rx="1.5"></rect>`;
    })
    .join("");

  const first = new Date(hourly[0].hour).toLocaleTimeString("es-ES", { hour: "2-digit" });
  const last = new Date(hourly[hourly.length - 1].hour).toLocaleTimeString("es-ES", {
    hour: "2-digit",
  });

  box.innerHTML = `<div class="sparkline-head"><span>${first}</span><span>actividad por hora</span><span>${last}</span></div><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Actividad por hora">${bars}</svg>`;
}

function renderPipeline(bot) {
  const box = $("pipeline");
  if (!box) return;

  const config = state.config || {};
  const stats = bot.stats || {};
  const rules = Array.isArray(config.rules) ? config.rules : [];
  const activeRules = rules.filter((rule) => rule.enabled !== false).length;
  const aiEnabled = Boolean(config.ai?.enabled);
  const aiMetrics = bot.lastAiMetrics;
  const photos = bot.photos || {};
  const resguardos = bot.resguardos || {};
  const connected = bot.status === "connected";
  const linkState = connected
    ? "ok"
    : ["connecting", "qr", "pairing", "reconnecting"].includes(bot.status)
      ? "warn"
      : "bad";

  const account = bot.me?.name || (bot.me?.number ? `+${maskPhoneUi(bot.me.number)}` : "Conectado");
  const nodes = [
    {
      label: "WhatsApp",
      detail: connected ? account : STATUS[bot.status]?.text || bot.status,
      state: linkState,
      count: stats.received ?? 0,
    },
    {
      label: "Reglas",
      detail: `${activeRules} activa(s)`,
      state: activeRules ? "ok" : "idle",
      count: stats.ruleReplies ?? 0,
    },
    {
      label: "IA",
      detail: aiEnabled ? (aiMetrics ? `${aiMetrics.tokensPerSecond} tok/s` : "Sin llamadas") : "Apagada",
      state: aiEnabled ? (aiMetrics ? "ok" : "warn") : "idle",
      count: stats.aiReplies ?? 0,
    },
    {
      label: "Respuesta",
      detail: connected ? "Lista" : "En espera",
      state: connected ? "ok" : "idle",
      count: stats.sent ?? 0,
    },
    {
      label: "Resguardos",
      detail: resguardos.enabled
        ? `${resguardos.stats?.openServices ?? 0} abierto(s)`
        : "Apagado",
      state: resguardos.enabled ? "ok" : "idle",
      count: resguardos.stats?.services ?? 0,
    },
    {
      label: "Fotos",
      detail: photos.enabled ? `${photos.stats?.pending ?? 0} pendiente(s)` : "Apagado",
      state: photos.enabled ? "ok" : "idle",
      count: photos.stats?.uploaded ?? 0,
    },
    {
      label: "Hoja",
      detail: config.resguardos?.sheetId ? "Configurada" : "Sin configurar",
      state: config.resguardos?.sheetId ? "ok" : "warn",
      count: resguardos.stats?.pending ?? 0,
    },
  ];

  box.innerHTML = nodes
    .map(
      (node) => `<div class="pipe-node ${node.state}">
        <span class="pipe-dot"></span>
        <div class="pipe-copy">
          <strong>${escapeHtml(node.label)}</strong>
          <small>${escapeHtml(node.detail)}</small>
        </div>
        <b>${escapeHtml(node.count)}</b>
      </div>`,
    )
    .join("");

  const hint = $("pipelineHint");
  if (hint) hint.textContent = connected ? "actualizado en vivo" : "sin conexión";
}

function renderHeroStrip(bot) {
  const lastEvent = $("heroLastEvent");
  if (lastEvent) {
    const last = state.activity.items[0];
    lastEvent.textContent = last ? `${last.title} · ${formatAgo(last.at)}` : "Sin actividad todavía";
    lastEvent.title = last ? last.title : "";
  }

  const pending =
    (bot?.photos?.stats?.pending ?? 0) + (bot?.resguardos?.stats?.pending ?? 0);
  const pendingElement = $("heroPending");
  if (pendingElement) pendingElement.textContent = `${pending} por enviar`;

  const queueElement = $("heroQueue");
  if (queueElement) queueElement.textContent = `${bot?.queuedChats ?? 0} chat(s)`;

  const topbarEvent = $("topbarLastEvent");
  if (topbarEvent) {
    const item = state.activity.items[0];
    topbarEvent.textContent = item
      ? `${item.title} · ${formatAgo(item.at)}`
      : "Sin actividad todavía";
  }

  const topbarPending = $("topbarPending");
  if (topbarPending) {
    topbarPending.textContent = String(pending);
    topbarPending.classList.toggle("alert", pending > 0);
  }

  const topbarOpen = $("topbarOpen");
  if (topbarOpen) {
    const openServices =
      bot?.resguardos?.stats?.openServices ??
      (bot?.resguardos?.services || []).filter((service) => !service.closed).length;
    topbarOpen.textContent = String(openServices);
  }
}

function renderOverview(bot) {
  if (!bot) return;

  const resguardos = bot.resguardos || {};
  const services = resguardos.services || [];
  const pending = services.filter((service) =>
    (service.hitos || []).some((hito) => hito.dirty),
  );
  const columns = [
    {
      label: "En curso",
      items: services.filter((service) => service.status === "EN CURSO"),
      empty: "Sin servicios abiertos",
    },
    {
      label: "Finalizado",
      items: services.filter((service) => service.status === "FINALIZADO"),
      empty: "Sin finalizados",
    },
    {
      label: "Incompleto",
      items: services.filter((service) => service.status === "INCOMPLETO"),
      empty: "Sin incompletos",
    },
    { label: "Pendientes", items: pending, empty: "Todo enviado", pending: true },
  ];

  const board = $("ovResguardoBoard");
  if (board) {
    board.innerHTML = columns
      .map((column) => {
        const rows = column.items.slice(0, 4).map((service) => {
          const title = service.placa || service.cuenta || service.sender || "Servicio";
          const hitos = (service.hitos || []).length;
          const detail = column.pending
            ? `${(service.hitos || []).filter((hito) => hito.dirty).length} pendiente(s)`
            : [service.sender, hitos ? `${hitos} punto(s)` : ""].filter(Boolean).join(" · ");
          return `<div class="kanban-item"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(
            detail,
          )}</small></div>`;
        });
        return `<div class="kanban-col">
          <div class="kanban-head"><span>${column.label}</span><b>${column.items.length}</b></div>
          ${rows.length ? rows.join("") : `<span class="kanban-empty">${column.empty}</span>`}
        </div>`;
      })
      .join("");
  }

  const resguardoBadge = $("ovResguardosBadge");
  if (resguardoBadge) {
    resguardoBadge.textContent = resguardos.enabled ? "Activo" : "Apagado";
    resguardoBadge.className = `badge ${resguardos.enabled ? "ok" : ""}`;
  }

  const photos = bot.photos || {};
  const photoBadge = $("ovPhotosBadge");
  if (photoBadge) {
    photoBadge.textContent = photos.enabled ? "Activo" : "Apagado";
    photoBadge.className = `badge ${photos.enabled ? "ok" : ""}`;
  }
  const photoBox = $("ovPhotos");
  if (photoBox) {
    photoBox.innerHTML = [
      ["Subidas", photos.stats?.uploaded ?? 0],
      ["Pend.", photos.stats?.pending ?? 0],
      ["Lotes", photos.stats?.batches ?? 0],
      ["Errores", photos.stats?.failed ?? 0],
    ]
      .map(
        ([label, value]) =>
          `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(
            value,
          )}</strong></div>`,
      )
      .join("");
  }

  const metrics = bot.lastAiMetrics;
  const aiBadge = $("ovAiBadge");
  if (aiBadge) {
    aiBadge.textContent = state.config?.ai?.enabled ? "Activa" : "Apagada";
    aiBadge.className = `badge ${state.config?.ai?.enabled ? "ok" : ""}`;
  }
  const aiBox = $("ovAi");
  if (aiBox) {
    aiBox.innerHTML = [
      ["Modelo", state.config?.ai?.model || "—"],
      ["Lat.", metrics ? `${(metrics.totalMs / 1000).toFixed(1)} s` : "—"],
      ["Tok/s", metrics?.tokensPerSecond ?? "—"],
      ["Resp.", bot.stats?.aiReplies ?? 0],
    ]
      .map(
        ([label, value]) =>
          `<div class="stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(
            value,
          )}</strong></div>`,
      )
      .join("");
  }

  const uptime = state.bootedAt
    ? Math.floor((Date.now() - state.bootedAt) / 1000)
    : state.app?.uptime || 0;
  const last = state.activity.summary?.lastAt;
  const health = $("ovHealth");
  if (health) {
    health.innerHTML = [
      ["Uptime", formatUptime(uptime)],
      ["Última actividad", last ? formatAgo(last) : "—"],
      ["Cola", `${bot.queuedChats ?? 0} chat(s)`],
      ["Errores", bot.stats?.errors ?? 0],
    ]
      .map(
        ([label, value]) =>
          `<div class="health-item"><span>${escapeHtml(label)}</span><strong>${escapeHtml(
            value,
          )}</strong></div>`,
      )
      .join("");
  }
  const healthBadge = $("ovHealthBadge");
  if (healthBadge) {
    const stable = bot.status === "connected";
    healthBadge.textContent = stable ? "Estable" : "Atención";
    healthBadge.className = `badge ${stable ? "ok" : "warn"}`;
  }

  renderHeroStrip(bot);
}

async function copyText(text, message = "Copiado") {
  try {
    await navigator.clipboard.writeText(text);
    toast(message, "ok");
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
      toast(message, "ok");
    } catch {
      toast("No se pudo copiar", "error");
    }
    area.remove();
  }
}

function renderMentionKnowledge() {
  const list = $("mentionKnowledgeList");
  if (!list) return;
  const items = state.mentionKnowledge || [];
  if (!items.length) {
    list.innerHTML = '<p class="muted small">Sin conocimiento cargado todavía.</p>';
    return;
  }
  list.innerHTML = items
    .map(
      (item, index) => `<div class="photo-batch">
        <strong>${escapeHtml(item.label || item.jid)}</strong>
        <small>${escapeHtml(item.jid)}</small>
        <small>${escapeHtml((item.text || "").slice(0, 140))}${item.text?.length > 140 ? "…" : ""}</small>
        <button class="btn small" type="button" data-knowledge-delete="${index}">Quitar</button>
      </div>`,
    )
    .join("");
  for (const button of list.querySelectorAll("[data-knowledge-delete]")) {
    button.addEventListener("click", () => {
      state.mentionKnowledge.splice(Number(button.dataset.knowledgeDelete), 1);
      renderMentionKnowledge();
      toast("Conocimiento quitado (pulsa Guardar IA para aplicar)", "ok");
    });
  }
}

async function loadMentionGroups() {
  const list = $("mentionGroupList");
  if (list) list.innerHTML = '<p class="muted small">Buscando grupos…</p>';
  try {
    const data = await api("/api/groups");
    const groups = data.groups || [];
    const datalist = $("mentionGroups");
    datalist.innerHTML = "";
    for (const group of groups) {
      const option = document.createElement("option");
      option.value = group.id;
      option.label = group.name;
      datalist.appendChild(option);
    }

    if (list) {
      if (!groups.length) {
        list.innerHTML =
          '<p class="muted small">No se encontraron grupos. Comprueba que WhatsApp esté conectado.</p>';
        return;
      }
      list.innerHTML = groups
        .map(
          (group) => `<button class="photo-group" type="button" data-id="${escapeHtml(
            group.id,
          )}"><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml(
            group.id,
          )} · ${escapeHtml(group.size)} miembros</small></button>`,
        )
        .join("");

      for (const button of list.querySelectorAll("button[data-id]")) {
        button.addEventListener("click", () => {
          $("mentionKnowledgeJid").value = button.dataset.id;
          const name = button.querySelector("strong")?.textContent || "";
          toast(`Grupo seleccionado: ${name}`, "ok");
        });
      }
    }
  } catch (error) {
    if (list) list.innerHTML = "";
    toast(error.message, "error");
  }
}

function addMentionKnowledge() {
  const jid = $("mentionKnowledgeJid").value.trim();
  const text = $("mentionKnowledgeText").value.trim();
  if (!jid || !text) {
    toast("Elige el grupo y escribe el conocimiento", "error");
    return;
  }
  let label = "";
  for (const option of $("mentionGroups").options || []) {
    if (option.value === jid) {
      label = option.label || "";
      break;
    }
  }
  state.mentionKnowledge = state.mentionKnowledge || [];
  const entry = { jid, label, text };
  const existing = state.mentionKnowledge.findIndex((item) => item.jid === jid);
  if (existing >= 0) state.mentionKnowledge[existing] = entry;
  else state.mentionKnowledge.push(entry);
  renderMentionKnowledge();
  $("mentionKnowledgeText").value = "";
  toast("Conocimiento guardado en la lista (pulsa Guardar IA para aplicar)", "ok");
}

async function loadPhotoGroups() {
  const list = $("photoGroupList");
  list.innerHTML = '<p class="muted small">Buscando grupos…</p>';
  try {
    const data = await api("/api/photos/groups");
    const groups = data.groups || [];
    const datalist = $("photoGroups");
    datalist.innerHTML = "";
    for (const group of groups) {
      const option = document.createElement("option");
      option.value = group.id;
      option.label = group.name;
      datalist.appendChild(option);
    }

    if (!groups.length) {
      list.innerHTML =
        '<p class="muted small">No se encontraron grupos. Comprueba que WhatsApp esté conectado.</p>';
      return;
    }

    list.innerHTML = groups
      .map(
        (group) => `<button class="photo-group" type="button" data-id="${escapeHtml(
          group.id,
        )}"><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml(
          group.id,
        )} · ${escapeHtml(group.size)} miembros</small></button>`,
      )
      .join("");

    for (const button of list.querySelectorAll("button[data-id]")) {
      button.addEventListener("click", () => {
        $("photosGroup").value = button.dataset.id;
        const name = button.querySelector("strong")?.textContent || "";
        toast(`Grupo seleccionado: ${name}`, "ok");
      });
    }
  } catch (error) {
    list.innerHTML = "";
    toast(error.message, "error");
  }
}

async function detectTelegramChats() {
  const box = $("photosTelegramChats");
  box.innerHTML = '<p class="muted small">Consultando Telegram…</p>';
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/photos/telegram-chats");
    const chats = data.chats || [];
    if (!chats.length) {
      box.innerHTML =
        '<p class="muted small">No hay chats recientes. Escribe o publica algo en el canal/grupo y vuelve a intentar.</p>';
      return;
    }
    box.innerHTML = chats
      .map(
        (chat) => `<button class="photo-chat" type="button" data-id="${escapeHtml(
          chat.id,
        )}"><strong>${escapeHtml(chat.title)}</strong><small>${escapeHtml(
          chat.id,
        )} · ${escapeHtml(chat.type)}</small></button>`,
      )
      .join("");

    for (const button of box.querySelectorAll("button[data-id]")) {
      button.addEventListener("click", () => {
        $("photosTelegramChatId").value = button.dataset.id;
        toast("Chat de Telegram seleccionado", "ok");
      });
    }
  } catch (error) {
    box.innerHTML = "";
    toast(error.message, "error");
  }
}

async function testTelegram() {
  const output = $("photosTelegramResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/photos/test-telegram", { method: "POST", body: "{}" });
    output.textContent = `✅ Telegram respondió. Chat: ${data.chat.title || data.chat.id}`;
    toast("Telegram funciona", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

async function testWebhook() {
  const output = $("photosWebhookResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/photos/test-webhook", { method: "POST", body: "{}" });
    output.textContent = `✅ Webhook conectado.\n${JSON.stringify(data.response, null, 2)}`;
    toast("Webhook conectado", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

function generateSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const secret = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  $("photosWebhookSecret").value = secret;
  toast("Clave generada. Cópiala también en Apps Script.", "ok");
}

function copyScriptConfig() {
  const secret = $("photosWebhookSecret").value.trim();
  const sheetName = $("photosSheetName").value.trim() || "Fotos";
  const snippet = [
    "// Pega estas líneas al inicio de Code.gs",
    `const SECRET = ${JSON.stringify(secret)};`,
    `const SHEET_NAME_DEFAULT = ${JSON.stringify(sheetName)};`,
  ].join("\n");
  copyText(snippet, "Configuración copiada. Pégala en Apps Script.");
}

async function flushPhotos() {
  try {
    const data = await api("/api/photos/flush", { method: "POST", body: "{}" });
    state.bot.photos = data.photos;
    renderPhotosStatus(data.photos);
    toast("Pendientes enviados", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadResguardoGroups() {
  const list = $("resguardoGroupList");
  list.innerHTML = '<p class="muted small">Buscando grupos…</p>';
  try {
    const data = await api("/api/photos/groups");
    const groups = data.groups || [];
    const datalist = $("photoGroups");
    datalist.innerHTML = "";
    for (const group of groups) {
      const option = document.createElement("option");
      option.value = group.id;
      option.label = group.name;
      datalist.appendChild(option);
    }
    if (!groups.length) {
      list.innerHTML =
        '<p class="muted small">No se encontraron grupos. Comprueba que WhatsApp esté conectado.</p>';
      return;
    }
    list.innerHTML = groups
      .map(
        (group) => `<button class="photo-group" type="button" data-id="${escapeHtml(
          group.id,
        )}"><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml(
          group.id,
        )} · ${escapeHtml(group.size)} miembros</small></button>`,
      )
      .join("");
    for (const button of list.querySelectorAll("button[data-id]")) {
      button.addEventListener("click", () => {
        $("resguardosGroup").value = button.dataset.id;
        const name = button.querySelector("strong")?.textContent || "";
        toast(`Grupo seleccionado: ${name}`, "ok");
      });
    }
  } catch (error) {
    list.innerHTML = "";
    toast(error.message, "error");
  }
}

async function detectResguardoTelegramChats() {
  const box = $("resguardoTelegramChats");
  box.innerHTML = '<p class="muted small">Consultando Telegram…</p>';
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/resguardos/telegram-chats");
    const chats = data.chats || [];
    if (!chats.length) {
      box.innerHTML =
        '<p class="muted small">No hay chats recientes. Escribe o publica algo en el destino y vuelve a intentar.</p>';
      return;
    }
    box.innerHTML = chats
      .map(
        (chat) => `<button class="photo-chat" type="button" data-id="${escapeHtml(
          chat.id,
        )}"><strong>${escapeHtml(chat.title || chat.id)}</strong><small>${escapeHtml(
          chat.id,
        )} · ${escapeHtml(chat.type)}</small></button>`,
      )
      .join("");
    for (const button of box.querySelectorAll("button[data-id]")) {
      button.addEventListener("click", () => {
        $("resguardosTelegramChatId").value = button.dataset.id;
        toast("Destino de Telegram seleccionado", "ok");
      });
    }
  } catch (error) {
    box.innerHTML = "";
    toast(error.message, "error");
  }
}

async function testResguardoTelegram() {
  const output = $("resguardosTelegramResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/resguardos/test-telegram", { method: "POST", body: "{}" });
    output.textContent = `✅ Telegram respondió. Chat: ${data.chat.title || data.chat.id}`;
    toast("Telegram de resguardos funciona", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

async function testResguardoWebhook() {
  const output = $("resguardosWebhookResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/resguardos/test-webhook", { method: "POST", body: "{}" });
    output.textContent = `✅ Webhook de Resguardos conectado.\n${JSON.stringify(data.response, null, 2)}`;
    toast("Webhook de resguardos conectado", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

function generateResguardoSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const secret = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  $("resguardosWebhookSecret").value = secret;
  toast("Clave generada. Cópiala también en el Apps Script de Resguardos.", "ok");
}

async function testResguardoGoogle() {
  const output = $("resguardosGoogleResult");
  output.classList.remove("hidden");
  output.textContent = "Probando…";
  try {
    await saveConfig("Datos guardados");
    const data = await api("/api/resguardos/test-google", { method: "POST", body: "{}" });
    output.textContent = `✅ Google AI respondió.\n${JSON.stringify(data.result, null, 2)}`;
    toast("Google AI funciona", "ok");
  } catch (error) {
    output.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
}

async function flushResguardos() {
  try {
    const data = await api("/api/resguardos/flush", { method: "POST", body: "{}" });
    if (state.bot) state.bot.resguardos = data.resguardos;
    renderResguardoStatus(data.resguardos);
    toast("Pendientes de resguardos enviados", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

let ultimoDiagnosticoTexto = "";

function formatResguardoDiagnostico(data) {
  const hoy = data?.hoy || {};
  const lines = [
    `Día ${data?.dia || "—"}`,
    `Recibidas: ${hoy.recibidas ?? 0} · Subidas: ${hoy.subidas ?? 0} · Fallidas: ${hoy.fallidas ?? 0}`,
    `Reportes de texto: ${hoy.reportesTexto ?? 0} · Términos: ${hoy.terminos ?? 0} · Pendientes: ${hoy.pendientes ?? 0}`,
    `IA: ${data?.ia?.enabled ? "sí" : "no"} · llamadas ${data?.ia?.calls ?? 0} · errores ${data?.ia?.errors ?? 0}`,
  ];
  const ultimos = (data?.ultimos || []).slice(0, 15);
  if (ultimos.length) {
    lines.push("", "Últimos movimientos:");
    for (const item of ultimos) {
      const hora = new Date(item.at).toLocaleTimeString();
      const quien = item.sender || "";
      const extra = item.error ? ` · ${item.error}` : "";
      lines.push(`${hora} ${item.state}${quien ? ` · ${quien}` : ""}${extra}`);
    }
  }
  return lines.join("\n");
}

function formatResguardoDiagnosticoCompleto(data) {
  const hoy = data?.hoy || {};
  const lines = [
    `Diagnóstico de resguardos · ${data?.dia || "—"}`,
    `Recibidas: ${hoy.recibidas ?? 0} · Subidas: ${hoy.subidas ?? 0} · Fallidas: ${hoy.fallidas ?? 0}`,
    `Reportes de texto: ${hoy.reportesTexto ?? 0} · Términos: ${hoy.terminos ?? 0} · Pendientes: ${hoy.pendientes ?? 0}`,
    `IA: ${data?.ia?.enabled ? "sí" : "no"} · llamadas ${data?.ia?.calls ?? 0} · errores ${data?.ia?.errors ?? 0} · modelo ${data?.ia?.model || "—"}`,
    `Archivo de registro: ${data?.registro || "—"}`,
    "",
    "Servicios en memoria (incluye cerrados si aún están en cola):",
  ];

  const servicios = data?.cola?.servicios || [];
  if (servicios.length) {
    for (const service of servicios) {
      const cierre = service.closeReason ? ` · cierre: ${service.closeReason}` : "";
      lines.push(
        `- ${service.id} · ${service.sender || "—"} <${service.senderJid || "—"}> · ${service.group || "—"} · ${service.status}${cierre}`,
      );
      lines.push(
        `  placa: ${service.placa || "—"} · cuenta: ${service.cuenta || "—"} · tipo: ${service.tipo || "—"} (${service.totalPuntos ?? "—"} punto(s))`,
      );
      for (const hito of service.hitos || []) {
        lines.push(
          `  · reporte ${hito.id} · ${hito.phase} · ${hito.status} · ${hito.count} foto(s)${hito.dirty ? " · pendiente" : ""}${hito.destino ? ` · destino: ${hito.destino}` : ""}`,
        );
      }
    }
  } else {
    lines.push("- (ninguno en memoria)");
  }

  const ultimos = data?.ultimos || [];
  lines.push("", `Eventos (${data?.eventos ?? ultimos.length}, se muestran ${ultimos.length} de más recientes a más antiguos):`);
  for (const item of ultimos) {
    lines.push(JSON.stringify(item));
  }
  return lines.join("\n");
}

function resguardoDiagnosticoQuery() {
  const params = new URLSearchParams({ limite: "500" });
  const desde = $("resguardosDiagDesde")?.value;
  const hasta = $("resguardosDiagHasta")?.value;
  const servicio = $("resguardosDiagServicio")?.value.trim();
  const texto = $("resguardosDiagTexto")?.value.trim();
  if (desde) params.set("desde", desde);
  if (hasta) params.set("hasta", hasta);
  if (servicio) params.set("servicio", servicio);
  if (texto) params.set("texto", texto);
  return params.toString();
}

async function showResguardoDiagnostico() {
  const box = $("resguardosDiagnostico");
  if (!box) return;
  box.classList.remove("hidden");
  box.textContent = "Consultando…";
  try {
    const data = await api("/api/resguardos/diagnostico");
    ultimoDiagnosticoTexto = formatResguardoDiagnosticoCompleto(data);
    box.textContent = formatResguardoDiagnostico(data);
  } catch (error) {
    box.textContent = `No se pudo obtener el diagnóstico: ${error.message}`;
  }
}

async function cargarDiagnosticoResguardos() {
  const box = $("resguardosDiagnostico");
  if (!box) return;
  box.classList.remove("hidden");
  box.textContent = "Consultando…";
  try {
    const data = await api(`/api/resguardos/diagnostico?${resguardoDiagnosticoQuery()}`);
    ultimoDiagnosticoTexto = formatResguardoDiagnosticoCompleto(data);
    box.textContent = ultimoDiagnosticoTexto;
  } catch (error) {
    box.textContent = `No se pudo obtener el diagnóstico: ${error.message}`;
    throw error;
  }
}

async function copiarDiagnosticoResguardos() {
  if (!ultimoDiagnosticoTexto) await cargarDiagnosticoResguardos();
  await copyText(ultimoDiagnosticoTexto, "Diagnóstico copiado");
}

async function descargarDiagnosticoResguardos() {
  if (!ultimoDiagnosticoTexto) await cargarDiagnosticoResguardos();
  const desde = $("resguardosDiagDesde")?.value || "hoy";
  const blob = new Blob([ultimoDiagnosticoTexto], { type: "text/plain;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `diagnostico-resguardos-${desde}.txt`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function formatPhotoDiagnostico(data) {
  const hoy = data?.hoy || {};
  const lines = [
    `Día ${data?.dia || "—"}`,
    `Recibidas: ${hoy.recibidas ?? 0} · Subidas: ${hoy.subidas ?? 0} · Fallidas: ${hoy.fallidas ?? 0}`,
    `Pendientes en cola: ${hoy.pendientes ?? 0} · Sin descifrar: ${hoy.noDescifradas ?? 0}`,
    `Archivo de cola: ${data?.cola?.archivo ? "sí (quedan fotos esperando)" : "no (cola vacía)"}`,
  ];

  const sinDescifrar = data?.noDescifradas;
  if (sinDescifrar?.total) {
    lines.push("", `⚠️ Mensajes que WhatsApp no pudo descifrar: ${sinDescifrar.total}`);
    for (const item of (sinDescifrar.last || []).slice(0, 5)) {
      lines.push(`  ${new Date(item.at).toLocaleTimeString()} · ${item.detalle || ""}`);
    }
  }

  const ultimos = (data?.ultimos || []).slice(0, 15);
  if (ultimos.length) {
    lines.push("", "Últimos movimientos:");
    for (const item of ultimos) {
      const hora = new Date(item.at).toLocaleTimeString();
      const quien = item.sender || "";
      const grupo = item.group ? ` · ${item.group}` : "";
      const extra = item.error ? ` · ${item.error}` : "";
      lines.push(`${hora} ${item.state}${quien ? ` · ${quien}` : ""}${grupo}${extra}`);
    }
  } else {
    lines.push("", "Todavía no hay fotos registradas hoy.");
  }

  return lines.join("\n");
}

async function showPhotoDiagnostico() {
  const box = $("photosDiagnostico");
  if (!box) return;
  box.classList.remove("hidden");
  box.textContent = "Consultando…";
  try {
    const data = await api("/api/photos/diagnostico");
    box.textContent = formatPhotoDiagnostico(data);
  } catch (error) {
    box.textContent = `No se pudo obtener el diagnóstico: ${error.message}`;
  }
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
}

function describeSchedule(schedule) {
  if (!schedule) return "";
  const margin = Number(schedule.windowMinutes) || 0;
  if (schedule.type === "once") {
    return `Una vez · ${formatDateTime(schedule.at)} · margen ${margin} min`;
  }
  const when = schedule.type === "daily" ? "Diario" : "Semanal";
  const days =
    schedule.type === "weekly"
      ? ` · ${(schedule.days || [])
          .map((value) => WEEKDAY_LABELS.find((day) => day.value === value)?.label || "?")
          .join(" ")}`
      : "";
  const until = schedule.until ? ` · hasta ${schedule.until}` : "";
  return `${when} · ${schedule.time}${days} · desde ${schedule.date}${until} · margen ${margin} min`;
}

function renderScheduled(items) {
  const list = $("scheduledList");
  if (!list) return;
  if (!items.length) {
    list.innerHTML = '<p class="muted small">No hay mensajes programados.</p>';
    return;
  }
  list.innerHTML = items
    .map((item) => {
      const status = SCHEDULED_STATUS[item.status] || { text: item.status, cls: "" };
      const target = item.target?.name || item.target?.jid || "—";
      const next = item.nextAt ? formatDateTime(item.nextAt) : "—";
      const media = item.attachment
        ? `<div class="scheduled-media">
             ${
               item.attachment.kind === "image"
                 ? `<img class="scheduled-thumb" src="/api/programados/adjuntos/${encodeURIComponent(
                     item.attachment.id,
                   )}" alt="" loading="lazy" />`
                 : '<span class="scheduled-audio">🎵</span>'
             }
             <small class="muted">${escapeHtml(item.attachment.name)}${
               item.attachment.voice ? " · nota de voz" : ""
             }</small>
           </div>`
        : "";
      return `<div class="scheduled-item">
        <div class="scheduled-head">
          <strong>${escapeHtml(target)}</strong>
          <span class="badge ${status.cls}">${escapeHtml(status.text)}</span>
        </div>
        ${item.text ? `<p class="scheduled-text">${escapeHtml(item.text)}</p>` : ""}
        ${media}
        <small class="muted">${escapeHtml(describeSchedule(item.schedule))}</small>
        <small class="muted">Próximo envío: ${escapeHtml(next)} · Enviados: ${item.sentCount ?? 0}</small>
        ${item.lastError ? `<small class="muted">Último aviso: ${escapeHtml(item.lastError)}</small>` : ""}
        <div class="row gap">
          ${
            item.status === "pendiente"
              ? `<button class="btn small" data-cancel="${item.id}" type="button">Cancelar</button>`
              : ""
          }
          <button class="btn small danger" data-remove="${item.id}" type="button">Eliminar</button>
        </div>
      </div>`;
    })
    .join("");
}

async function loadScheduled() {
  const data = await api("/api/programados");
  renderScheduledGroups();
  renderScheduled(data.items || []);
}

function renderScheduledGroups() {
  const select = $("scheduledGroup");
  if (!select) return;
  const current = select.value;
  const groups = new Map();
  for (const chat of state.chats) {
    if (chat.isGroup) groups.set(chat.id, chat.name || chat.id);
  }
  for (const group of state.groups) {
    groups.set(group.id, group.name || group.id);
  }
  const entries = [...groups.entries()].sort((a, b) => a[1].localeCompare(b[1], "es"));
  const empty = entries.length ? "— Ninguno —" : "— Ninguno (sin grupos cargados) —";
  select.innerHTML =
    `<option value="">${empty}</option>` +
    entries
      .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`)
      .join("");
  if (current && groups.has(current)) select.value = current;
}

async function refreshScheduledGroups(notify = false) {
  try {
    const data = await api("/api/groups");
    state.groups = data.groups || [];
    renderScheduledGroups();
  } catch (error) {
    renderScheduledGroups();
    if (notify) toast(error.message, "error");
  }
}

function fileKind(file) {
  const mime = String(file?.type || "").toLowerCase();
  if (["image/jpeg", "image/png", "image/webp"].includes(mime)) return "image";
  if (["audio/mpeg", "audio/ogg", "audio/mp4", "audio/x-m4a"].includes(mime)) return "audio";
  const ext = String(file?.name || "").split(".").pop()?.toLowerCase();
  if (["jpg", "jpeg", "png", "webp"].includes(ext)) return "image";
  if (["mp3", "ogg", "m4a"].includes(ext)) return "audio";
  return null;
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function syncScheduledFile() {
  const file = $("scheduledFile")?.files?.[0] || null;
  const preview = $("scheduledAttachmentPreview");
  const voiceBox = $("scheduledVoiceBox");
  if (!preview) return;

  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  preview.innerHTML = "";
  preview.classList.toggle("hidden", !file);

  const kind = file ? fileKind(file) : null;
  voiceBox?.classList.toggle("hidden", kind !== "audio");
  if (kind !== "audio") $("scheduledVoice").checked = false;
  if (!file) return;

  const url = URL.createObjectURL(file);
  state.previewUrl = url;
  if (kind === "image") {
    const image = document.createElement("img");
    image.src = url;
    image.alt = file.name;
    preview.appendChild(image);
  } else {
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = url;
    preview.appendChild(audio);
  }

  const meta = document.createElement("div");
  meta.className = "attachment-meta";
  const name = document.createElement("strong");
  name.textContent = file.name;
  const details = document.createElement("small");
  details.className = "muted";
  details.textContent = `${formatBytes(file.size)} · ${
    kind === "image" ? "foto" : kind === "audio" ? "audio" : "formato no admitido"
  }`;
  meta.append(name, details);
  preview.appendChild(meta);
}

async function uploadScheduledFile(file) {
  const headers = {
    "Content-Type": file.type || "application/octet-stream",
    "X-File-Name": encodeURIComponent(file.name || "adjunto"),
  };
  if (state.security.enabled) {
    headers["X-Stepup-Token"] = await promptStepupPin();
  }

  let response;
  try {
    response = await fetch("/api/programados/adjuntos", {
      method: "POST",
      headers,
      body: file,
    });
  } catch {
    throw new Error("No se pudo subir el archivo. Comprueba que el bot sigue encendido.");
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) throw new Error(data?.error || "No se pudo subir el archivo");
  return data.attachment;
}

function syncScheduledType() {
  const type = $("scheduledType").value;
  $("scheduledOnceBox").classList.toggle("hidden", type !== "once");
  $("scheduledRepeatBox").classList.toggle("hidden", type === "once");
  $("scheduledDaysBox").classList.toggle("hidden", type !== "weekly");
}

function initScheduledForm() {
  const days = $("scheduledDays");
  if (!days) return;
  if (!days.childElementCount) {
    days.innerHTML = WEEKDAY_LABELS.map(
      (day) =>
        `<label class="check"><input type="checkbox" value="${day.value}" /> ${day.label}</label>`,
    ).join("");
  }
  const pad = (value) => String(value).padStart(2, "0");
  const now = new Date();
  if (!$("scheduledDate").value) {
    $("scheduledDate").value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate(),
    )}`;
  }
  if (!$("scheduledAt").value) {
    const at = new Date(now.getTime() + 5 * 60000);
    $("scheduledAt").value = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(
      at.getDate(),
    )}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
  }
  syncScheduledType();
}

async function createScheduled(event) {
  event.preventDefault();
  const group = $("scheduledGroup").value;
  const number = $("scheduledTo").value.trim();
  if (group && number) {
    toast("Elige un grupo o un número, no ambos", "error");
    return;
  }
  if (!group && !number) {
    toast("Elige un grupo o escribe un número", "error");
    return;
  }

  const text = $("scheduledText").value.trim();
  const file = $("scheduledFile").files?.[0] || null;
  if (!text && !file) {
    toast("Escribe un mensaje o adjunta una foto o un audio", "error");
    return;
  }
  if (file) {
    const kind = fileKind(file);
    if (!kind) {
      toast("Formato no admitido: JPG, PNG, WEBP, MP3, OGG o M4A", "error");
      return;
    }
    if (file.size > ATTACHMENT_LIMITS[kind]) {
      toast(`El archivo supera ${formatBytes(ATTACHMENT_LIMITS[kind])}`, "error");
      return;
    }
  }

  const type = $("scheduledType").value;
  const schedule = {
    type,
    windowMinutes: Number($("scheduledWindow").value) || 0,
  };
  if (type === "once") {
    schedule.at = $("scheduledAt").value;
  } else {
    schedule.time = $("scheduledTime").value;
    schedule.date = $("scheduledDate").value;
    schedule.until = $("scheduledUntil").value || null;
    if (type === "weekly") {
      schedule.days = [...document.querySelectorAll("#scheduledDays input:checked")].map(
        (input) => Number(input.value),
      );
    }
  }

  const submit = event.target.querySelector('button[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    let attachment = null;
    if (file) attachment = await uploadScheduledFile(file);

    await api("/api/programados", {
      method: "POST",
      body: JSON.stringify({
        to: group || number,
        text,
        schedule,
        attachment: attachment
          ? {
              id: attachment.id,
              name: attachment.name,
              voice: $("scheduledVoice").checked,
            }
          : null,
      }),
    });
    $("scheduledText").value = "";
    $("scheduledTo").value = "";
    $("scheduledGroup").value = "";
    $("scheduledFile").value = "";
    syncScheduledFile();
    toast("Mensaje programado", "ok");
    await loadScheduled();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function openChat(chat) {
  state.activeChat = chat;
  $("chatModalName").textContent = chat.name || chat.phone || chat.id;
  $("chatModalJid").textContent = chat.id;
  $("chatModal").classList.remove("hidden");
  await loadMessages();
}

async function loadMessages() {
  if (!state.activeChat?.id) return;
  const data = await api(`/api/chats/${encodeURIComponent(state.activeChat.id)}/messages`);
  renderMessages(data.messages || []);
}

function renderMessages(messages) {
  const box = $("chatMessages");
  box.innerHTML = "";
  if (!messages.length) {
    box.innerHTML = '<div class="empty">Sin mensajes guardados todavía.</div>';
    return;
  }
  for (const message of messages) {
    const bubble = document.createElement("div");
    bubble.className = `bubble ${message.fromMe ? "me" : "them"}`;
    bubble.textContent = message.text || "(sin texto)";
    const time = document.createElement("time");
    time.textContent = formatTime(message.timestamp);
    bubble.appendChild(time);
    box.appendChild(bubble);
  }
  box.scrollTop = box.scrollHeight;
}

async function loadAiStatus() {
  const badge = $("aiBadge");
  try {
    const data = await api("/api/ai/status");
    if (data.ok) {
      badge.textContent = `Ollama · ${data.models.length} modelo(s)`;
      badge.className = "badge ok";
    } else {
      badge.textContent = "Ollama no disponible";
      badge.className = "badge bad";
    }
    const datalist = $("aiModels");
    datalist.innerHTML = "";
    for (const model of data.models || []) {
      const option = document.createElement("option");
      option.value = model.name;
      datalist.appendChild(option);
    }
  } catch {
    badge.textContent = "Sin conexión";
    badge.className = "badge bad";
  }
}

async function checkUpdates(force = false) {
  $("updatesInfo").textContent = "Comprobando…";
  const data = await api(`/api/updates${force ? "?force=1" : ""}`);
  state.updates = data;
  renderUpdates(data);
  return data;
}

function renderUpdates(data) {
  const info = $("updatesInfo");
  const list = $("updatesList");
  const apply = $("btnApplyUpdates");
  list.innerHTML = "";
  apply.disabled = true;

  if (!data) {
    info.textContent = "—";
    return;
  }
  if (!data.available) {
    info.textContent = data.message || "Actualizaciones no disponibles.";
    return;
  }
  if (data.error) {
    info.textContent = `Error: ${data.error}`;
    return;
  }
  if (data.noUpstream) {
    info.textContent = data.message || "Sin rama remota configurada.";
    return;
  }
  if (!data.behind) {
    info.textContent = `Al día · rama ${data.branch} · versión ${data.current}${
      data.dirty ? " · con cambios locales" : ""
    }`;
    return;
  }

  info.textContent = `${data.behind} actualización(es) disponible(s) en ${data.branch} (${data.upstream}).`;
  for (const commit of data.commits || []) {
    const element = document.createElement("div");
    element.className = "commit";
    element.innerHTML = `<strong>${escapeHtml(commit.subject || "")}</strong><small>${escapeHtml(
      commit.hash || "",
    )} · ${escapeHtml(commit.author || "")} · ${escapeHtml(commit.when || "")}</small>`;
    list.appendChild(element);
  }
  apply.disabled = Boolean(data.dirty);
  if (data.dirty) {
    info.textContent += " Hay cambios locales sin confirmar: no se puede aplicar.";
  }
}

function renderLastUpdate() {
  const box = $("lastUpdateBox");
  if (!state.lastUpdate) {
    box.textContent = "Todavía no se aplicó ninguna actualización.";
    return;
  }
  const date = state.lastUpdate.at ? new Date(state.lastUpdate.at).toLocaleString("es-ES") : "—";
  box.textContent = `Resultado: ${state.lastUpdate.result || "—"}\nFecha: ${date}\nCommit anterior: ${
    state.lastUpdate.previous ? state.lastUpdate.previous.slice(0, 7) : "—"
  }`;
}

function appendLog(entry) {
  const box = $("logBox");
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const line = document.createElement("span");
  line.className = `line ${entry.level || ""}`;
  line.textContent = `${formatClock(entry.time)} ${String(entry.level || "").toUpperCase()} ${
    entry.message
  }`;
  box.appendChild(line);
  while (box.childElementCount > 400) box.removeChild(box.firstChild);
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

async function loadLogs() {
  const data = await api("/api/logs");
  const box = $("logBox");
  box.innerHTML = "";
  for (const entry of data.logs || []) appendLog(entry);
  box.scrollTop = box.scrollHeight;
}

let chatRefreshTimer = null;
function scheduleChatRefresh() {
  if (chatRefreshTimer) return;
  chatRefreshTimer = setTimeout(() => {
    chatRefreshTimer = null;
    loadChats().catch(() => {});
    if (state.activeChat) loadMessages().catch(() => {});
  }, 500);
}

function connectEvents() {
  const source = new EventSource("/api/events");
  source.addEventListener("state", (event) => {
    try {
      applyBotState(JSON.parse(event.data));
    } catch {
      /* ignorado */
    }
  });
  source.addEventListener("log", (event) => {
    try {
      appendLog(JSON.parse(event.data));
    } catch {
      /* ignorado */
    }
  });
  source.addEventListener("chat", scheduleChatRefresh);
  source.addEventListener("updates", (event) => {
    try {
      renderUpdates(JSON.parse(event.data));
    } catch {
      /* ignorado */
    }
  });
  source.addEventListener("activity", (event) => {
    try {
      applyActivity(JSON.parse(event.data));
    } catch {
      /* ignorado */
    }
  });
}

function showTab(name) {
  for (const view of document.querySelectorAll(".view")) {
    view.classList.toggle("hidden", view.id !== `view-${name}`);
  }
  for (const button of document.querySelectorAll(".bottomnav button")) {
    button.classList.toggle("active", button.dataset.tab === name);
  }
  window.scrollTo({ top: 0, behavior: "instant" });

  if (name === "chats") loadChats().catch((error) => toast(error.message, "error"));
  if (name === "programados") {
    initScheduledForm();
    loadScheduled().catch((error) => toast(error.message, "error"));
    refreshScheduledGroups();
  }
  if (name === "ia") loadAiStatus();
  if (name === "actualizaciones") checkUpdates(false).catch(() => {});
  if (name === "registro") loadLogs().catch(() => {});
}

function waitForRestart() {
  toast("Reiniciando el bot…", "ok");
  const ping = async () => {
    try {
      await api("/api/state");
      location.reload();
    } catch {
      setTimeout(ping, 2000);
    }
  };
  setTimeout(ping, 3000);
}

function bindEvents() {
  for (const button of document.querySelectorAll(".bottomnav button")) {
    button.addEventListener("click", () => showTab(button.dataset.tab));
  }
  $("topbarStatus")?.addEventListener("click", () => showTab("estado"));

  $("btnShowQr").addEventListener("click", () => showQrMode());
  $("btnShowPairing").addEventListener("click", () => setLinkMode("pairing"));
  $("btnPairingQr").addEventListener("click", () => showQrMode());

  $("btnDisconnect").addEventListener("click", async () => {
    try {
      const data = await api("/api/disconnect", { method: "POST", body: "{}" });
      applyBotState(data.bot);
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnLogout").addEventListener("click", async () => {
    if (!confirm("¿Desvincular WhatsApp de esta tablet? Tendrás que volver a vincularla.")) {
      return;
    }
    try {
      const data = await api("/api/logout", { method: "POST", body: "{}" });
      applyBotState(data.bot);
      toast("WhatsApp desvinculado", "ok");
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("pairingForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const phone = $("pairingPhone").value.trim();
    if (!phone) {
      toast("Escribe el número con código de país", "error");
      return;
    }

    state.pairingLoading = true;
    state.linkMode = "pairing";
    if (state.bot) applyBotState(state.bot);

    try {
      const data = await api("/api/pairing", {
        method: "POST",
        body: JSON.stringify({ phoneNumber: phone }),
      });
      applyBotState(data.bot);
      toast("Código generado. Escríbelo en el teléfono.", "ok");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      state.pairingLoading = false;
      if (state.bot) applyBotState(state.bot);
    }
  });

  $("btnRefreshChats").addEventListener("click", () =>
    loadChats().catch((error) => toast(error.message, "error")),
  );

  $("btnDetectGroups").addEventListener("click", () => {
    loadPhotoGroups().catch((error) => toast(error.message, "error"));
  });
  $("btnTestTelegram").addEventListener("click", () => {
    testTelegram().catch((error) => toast(error.message, "error"));
  });
  $("btnDetectTelegramChats").addEventListener("click", () => {
    detectTelegramChats().catch((error) => toast(error.message, "error"));
  });
  $("btnTestWebhook").addEventListener("click", () => {
    testWebhook().catch((error) => toast(error.message, "error"));
  });
  $("btnGenerateSecret").addEventListener("click", generateSecret);
  $("btnCopyScriptConfig").addEventListener("click", copyScriptConfig);
  $("btnCopyHeaders").addEventListener("click", () =>
    copyText(PHOTO_HEADERS.join("\t"), "Columnas copiadas"),
  );
  $("btnFlushPhotos").addEventListener("click", () => {
    flushPhotos().catch((error) => toast(error.message, "error"));
  });
  $("btnPhotoDiagnostico").addEventListener("click", () => {
    showPhotoDiagnostico().catch((error) => toast(error.message, "error"));
  });

  $("btnDetectResguardoGroups").addEventListener("click", () => {
    loadResguardoGroups().catch((error) => toast(error.message, "error"));
  });
  $("btnTestResguardoTelegram").addEventListener("click", () => {
    testResguardoTelegram().catch((error) => toast(error.message, "error"));
  });
  $("btnDetectResguardoTelegramChats").addEventListener("click", () => {
    detectResguardoTelegramChats().catch((error) => toast(error.message, "error"));
  });
  $("btnTestResguardoWebhook").addEventListener("click", () => {
    testResguardoWebhook().catch((error) => toast(error.message, "error"));
  });
  $("btnGenerateResguardoSecret").addEventListener("click", generateResguardoSecret);
  $("btnTestResguardoGoogle").addEventListener("click", () => {
    testResguardoGoogle().catch((error) => toast(error.message, "error"));
  });
  $("btnFlushResguardos").addEventListener("click", () => {
    flushResguardos().catch((error) => toast(error.message, "error"));
  });
  $("btnResguardoDiagnostico").addEventListener("click", () => {
    showResguardoDiagnostico().catch((error) => toast(error.message, "error"));
  });
  $("btnResguardoDiagnosticoCompleto")?.addEventListener("click", () => {
    cargarDiagnosticoResguardos().catch((error) => toast(error.message, "error"));
  });
  $("btnCopiarDiagnostico")?.addEventListener("click", () => {
    copiarDiagnosticoResguardos().catch((error) => toast(error.message, "error"));
  });
  $("btnDescargarDiagnostico")?.addEventListener("click", () => {
    descargarDiagnosticoResguardos().catch((error) => toast(error.message, "error"));
  });

  $("btnSaveAsistencia")?.addEventListener("click", () => {
    saveConfig("Configuración de asistencia guardada").catch((error) => toast(error.message, "error"));
  });
  $("btnTestAsistenciaTelegram")?.addEventListener("click", () => {
    testAsistenciaTelegram().catch((error) => toast(error.message, "error"));
  });
  $("btnTestAsistenciaWebhook")?.addEventListener("click", () => {
    testAsistenciaWebhook().catch((error) => toast(error.message, "error"));
  });
  $("btnDetectAsistenciaTelegramChats")?.addEventListener("click", () => {
    detectAsistenciaTelegramChats().catch((error) => toast(error.message, "error"));
  });
  $("btnGenerateAsistenciaSecret")?.addEventListener("click", generateAsistenciaSecret);
  $("btnFlushAsistencia")?.addEventListener("click", () => {
    flushAsistencia().catch((error) => toast(error.message, "error"));
  });
  $("btnAsistenciaDiagnostico")?.addEventListener("click", () => {
    showAsistenciaDiagnostico().catch((error) => toast(error.message, "error"));
  });
  $("asistenciaShowToken")?.addEventListener("change", () => {
    $("asistenciaTelegramToken").type = $("asistenciaShowToken").checked ? "text" : "password";
  });

  $("scheduledForm").addEventListener("submit", createScheduled);
  $("scheduledType").addEventListener("change", syncScheduledType);
  $("scheduledFile").addEventListener("change", syncScheduledFile);
  $("btnRefreshScheduled").addEventListener("click", () => {
    loadScheduled().catch((error) => toast(error.message, "error"));
    refreshScheduledGroups(true);
  });
  $("scheduledList").addEventListener("click", async (event) => {
    const cancel = event.target.closest("button[data-cancel]");
    const remove = event.target.closest("button[data-remove]");
    if (!cancel && !remove) return;
    try {
      if (cancel) {
        if (!confirm("¿Cancelar este mensaje programado?")) return;
        await api(`/api/programados/${cancel.dataset.cancel}/cancelar`, {
          method: "POST",
          body: "{}",
        });
        toast("Mensaje cancelado", "ok");
      } else {
        if (!confirm("¿Eliminar este mensaje programado?")) return;
        await api(`/api/programados/${remove.dataset.remove}`, { method: "DELETE" });
        toast("Mensaje eliminado", "ok");
      }
      await loadScheduled();
    } catch (error) {
      toast(error.message, "error");
    }
  });
  $("btnSavePhotos").addEventListener("click", async () => {
    try {
      await saveConfig("Configuración de fotos guardada");
    } catch (error) {
      toast(error.message, "error");
    }
  });
  $("photosShowToken").addEventListener("change", () => {
    $("photosTelegramToken").type = $("photosShowToken").checked ? "text" : "password";
  });
  $("btnSaveResguardos").addEventListener("click", async () => {
    try {
      await saveConfig("Configuración de resguardos guardada");
    } catch (error) {
      toast(error.message, "error");
    }
  });
  $("resguardosShowToken").addEventListener("change", () => {
    $("resguardosTelegramToken").type = $("resguardosShowToken").checked ? "text" : "password";
  });
  $("resguardosShowGoogleKey").addEventListener("change", () => {
    $("resguardosGoogleApiKey").type = $("resguardosShowGoogleKey").checked ? "text" : "password";
  });

  $("newChatForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const to = $("newChatTo").value.trim();
    const text = $("newChatText").value.trim();
    if (!to || !text) {
      toast("Completa el número y el mensaje", "error");
      return;
    }
    try {
      const result = await api("/api/messages", {
        method: "POST",
        body: JSON.stringify({ to, text }),
      });
      $("newChatText").value = "";
      toast("Mensaje enviado", "ok");
      await loadChats();
      openChat({ id: result.jid, name: result.jid });
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnCloseChat").addEventListener("click", () => {
    $("chatModal").classList.add("hidden");
    state.activeChat = null;
  });

  $("chatSendForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = $("chatSendText").value.trim();
    if (!text || !state.activeChat?.id) return;
    try {
      await api("/api/messages", {
        method: "POST",
        body: JSON.stringify({ to: state.activeChat.id, text }),
      });
      $("chatSendText").value = "";
      await loadMessages();
      await loadChats();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnNewRule").addEventListener("click", resetRuleForm);
  $("btnCancelRule").addEventListener("click", resetRuleForm);

  $("ruleForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const rule = {
      id: state.editingRule || `regla-${Date.now().toString(36)}`,
      enabled: $("ruleEnabled").checked,
      match: $("ruleMatch").value,
      pattern: $("rulePattern").value.trim(),
      response: $("ruleResponse").value.trim(),
      priority: Number($("rulePriority").value) || 100,
    };
    if (rule.match !== "any" && !rule.pattern) {
      toast("Escribe el texto o patrón de la regla", "error");
      return;
    }
    if (!rule.response) {
      toast("Escribe la respuesta de la regla", "error");
      return;
    }
    const rules = [...(state.config.rules || [])];
    const index = rules.findIndex((item) => item.id === rule.id);
    if (index >= 0) rules[index] = rule;
    else rules.push(rule);
    state.config.rules = rules;
    try {
      await saveConfig("Regla guardada");
      resetRuleForm();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("ruleList").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const id = button.dataset.id;
    if (button.dataset.action === "edit") {
      editRule(id);
      return;
    }
    if (button.dataset.action === "delete") {
      if (!confirm("¿Borrar esta regla?")) return;
      state.config.rules = (state.config.rules || []).filter((item) => item.id !== id);
      try {
        await saveConfig("Regla borrada");
        resetRuleForm();
      } catch (error) {
        toast(error.message, "error");
      }
    }
  });

  $("ruleList").addEventListener("change", async (event) => {
    const input = event.target.closest('input[data-action="toggle"]');
    if (!input) return;
    const rule = (state.config.rules || []).find((item) => item.id === input.dataset.id);
    if (!rule) return;
    rule.enabled = input.checked;
    try {
      await saveConfig(rule.enabled ? "Regla activada" : "Regla desactivada");
    } catch (error) {
      input.checked = !input.checked;
      rule.enabled = input.checked;
      toast(error.message, "error");
    }
  });

  $("btnRefreshModels").addEventListener("click", loadAiStatus);

  $("btnSaveAi").addEventListener("click", async () => {
    try {
      await saveConfig("Configuración de IA guardada");
      await loadAiStatus();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnMentionDetectGroups").addEventListener("click", loadMentionGroups);
  $("btnMentionKnowledgeAdd").addEventListener("click", addMentionKnowledge);

  $("btnTestMentionAi").addEventListener("click", async () => {
    const output = $("mentionAiTestResult");
    output.classList.remove("hidden");
    output.textContent = "Probando el módulo (Gemini)…";
    try {
      const data = await api("/api/ai-mentions/test", { method: "POST", body: "{}" });
      output.textContent = data.ok
        ? `OK — respondió desde: ${data.source}\n${data.text || ""}`
        : `Error: ${data.error || "sin detalle"}`;
    } catch (error) {
      output.textContent = `Error: ${error.message}`;
    }
  });

  $("aiTestForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const prompt = $("aiTestPrompt").value.trim();
    if (!prompt) {
      toast("Escribe una pregunta", "error");
      return;
    }
    const output = $("aiTestResult");
    output.classList.remove("hidden");
    output.textContent = "Pensando…";
    try {
      const data = await api("/api/ai/test", {
        method: "POST",
        body: JSON.stringify({ prompt }),
      });
      output.textContent = `${data.text}\n\n— ${data.metrics.tokensPerSecond} tok/s · ${
        data.metrics.evalCount
      } tokens · ${data.metrics.totalMs} ms`;
    } catch (error) {
      output.textContent = /fetch failed/i.test(error.message)
        ? `Error: ${error.message}\n\nEste botón prueba la IA local (Ollama en 127.0.0.1:11434) y no está corriendo. Inicia Ollama en Termux con: ollama serve. Para probar el módulo de etiquetas usa «Probar el módulo» en la tarjeta de arriba.`
        : `Error: ${error.message}`;
    }
  });

  $("btnSaveSettings").addEventListener("click", async () => {
    try {
      await saveConfig("Ajustes guardados");
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnSavePin").addEventListener("click", () => {
    savePin().catch((error) => toast(error.message, "error"));
  });
  $("btnRemovePin").addEventListener("click", () => {
    removePin().catch((error) => toast(error.message, "error"));
  });
  $("btnPinCancel")?.addEventListener("click", cancelStepupPin);
  $("pinStepupForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitStepupPin();
  });
  $("pinStepup")?.addEventListener("input", (event) => {
    if (event.target.value.replace(/\D/g, "").length === 4) submitStepupPin();
  });

  $("btnResetConfig").addEventListener("click", async () => {
    if (!confirm("¿Restaurar la configuración por defecto del repositorio?")) return;
    try {
      const data = await api("/api/config/reset", { method: "POST", body: "{}" });
      state.config = data.config;
      renderConfig();
      toast("Configuración restaurada", "ok");
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnExportConfig").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state.config, null, 2)], {
      type: "application/json",
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "config-bot-whatsapp.json";
    link.click();
    URL.revokeObjectURL(link.href);
  });

  $("btnCheckUpdates").addEventListener("click", () =>
    checkUpdates(true).catch((error) => toast(error.message, "error")),
  );

  $("btnApplyUpdates").addEventListener("click", async () => {
    if (!confirm("¿Aplicar la actualización? El bot se reiniciará solo.")) return;
    try {
      const data = await api("/api/updates/apply", { method: "POST", body: "{}" });
      toast(data.updated ? "Actualización aplicada" : data.message || "Sin cambios", "ok");
      if (data.restart) waitForRestart();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnRollback").addEventListener("click", async () => {
    if (!confirm("¿Restaurar la versión anterior del código?")) return;
    try {
      const data = await api("/api/updates/rollback", { method: "POST", body: "{}" });
      toast(`Restaurada la versión ${data.current}`, "ok");
      if (data.restart) waitForRestart();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("btnClearLogs").addEventListener("click", async () => {
    try {
      await api("/api/logs", { method: "DELETE" });
      $("logBox").innerHTML = "";
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("activityFilters").addEventListener("click", (event) => {
    const chip = event.target.closest("button[data-filter]");
    if (!chip) return;
    state.activity.filter = chip.dataset.filter;
    renderActivity();
  });

  $("btnActivityPause").addEventListener("click", (event) => {
    state.activity.paused = !state.activity.paused;
    event.currentTarget.textContent = state.activity.paused ? "reanudar" : "pausar";
    event.currentTarget.classList.toggle("warn", state.activity.paused);
    document.querySelector(".activity-card")?.classList.toggle("is-paused", state.activity.paused);
    const status = $("termStatus");
    if (status) status.textContent = state.activity.paused ? "pausado" : "monitor en vivo";
    if (!state.activity.paused) {
      loadActivity().catch((error) => toast(error.message, "error"));
    }
  });

  window.addEventListener("online", () => toast("Conexión restablecida", "ok"));
  window.addEventListener("offline", () => toast("Sin conexión a internet", "error"));
}

async function init() {
  bindEvents();
  connectEvents();
  initScheduledForm();
  initMatrixBackground();

  try {
    const data = await api("/api/state");
    state.app = data.app;
    state.config = data.config;
    state.lastUpdate = data.lastUpdate;

    $("appVersion").textContent = `v${data.app.version} · Node ${data.app.node}`;
    state.bootedAt = Date.now() - Number(data.app.uptime || 0) * 1000;
    renderConfig();
    applyBotState(data.bot);
    if (data.activity) state.activity.summary = data.activity;
    await refreshSecurity();

    await loadChats();
    await loadActivity().catch(() => {});
    loadLogs().catch(() => {});
  } catch (error) {
    toast(`No se pudo cargar el estado: ${error.message}`, "error");
  }

  setInterval(renderUptime, 30_000);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

init();
