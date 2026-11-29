// Inicio de sesión, renovación SSO y cierre de sesión por HTTP puro para cli-legalitas.
// Replica el flujo Auth.js + Keycloak de areaprivada.legalitas.com sin lanzar navegador ni guardar contraseñas.
//
// - `login`: pide DNI/NIE/CIF y contraseña de forma oculta por TTY (nunca por flags ni env), valida el acceso
//   a /digital-lawyer y guarda la jarra de cookies en ~/.legalitas/sesion.json (chmod 600).
// - `login --cookie`: guarda una cabecera Cookie obtenida del navegador (respaldo ante 2FA/WAF) tras verificarla.
// - `login --probe`: comprueba que el formulario de Keycloak es accesible sin enviar credenciales.
// - `renovar [--dias N] [--forzar]`: renueva la sesión de 30 días usando las cookies SSO de Keycloak, sin contraseña.
// - `logout [--limpiar]`: borra la sesión guardada (y opcionalmente estado.json).
//
// Variables solo para pruebas locales:
//   LEGALITAS_BASE       (http://127.0.0.1[:puerto] o http://localhost[:puerto])
//   LEGALITAS_AUTH_BASE  (http://127.0.0.1[:puerto] o http://localhost[:puerto])

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Fallo, leerStdin, registrarSecreto } from "./lib/cli.mjs";
import { analizarHtml, conversaciones, dirEstado } from "./nativo.mjs";

const BASE_REAL = "https://areaprivada.legalitas.com";
const AUTH_REAL = "https://auth.legalitas.com";
const CHAT = "/digital-lawyer";
const SESION_COOKIE = "__Secure-authjs.session-token";
const MAX_REDIRECTS = 10;
const UA = "python-httpx/0.28.1";

export const archivoSesion = () => join(dirEstado(), "sesion.json");

function origenPrueba(nombre) {
  const v = process.env[nombre];
  if (!v) return null;
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(v)) {
    throw new Fallo(`${nombre} solo admite http://127.0.0.1[:puerto] (es para pruebas)`, 2);
  }
  return v;
}

function entornos() {
  const baseApp = origenPrueba("LEGALITAS_BASE") ?? BASE_REAL;
  const baseAuth = origenPrueba("LEGALITAS_AUTH_BASE") ?? (origenPrueba("LEGALITAS_BASE") ? baseApp : AUTH_REAL);
  const uApp = new URL(baseApp);
  const uAuth = new URL(baseAuth);
  return { baseApp, baseAuth, hostApp: uApp.hostname, hostAuth: uAuth.hostname, protocolo: uApp.protocol };
}

// --- helpers HTML ---------------------------------------------------------------------------------------------------

const esEl = n => typeof n === "object" && n !== null;
function* recorrer(nodo) {
  for (const h of nodo.hijos ?? []) {
    if (esEl(h)) {
      yield h;
      yield* recorrer(h);
    }
  }
}
const buscar = (nodo, f) => [...recorrer(nodo)].filter(f);
function textoPlano(nodo) {
  const out = [];
  const ir = n => {
    for (const h of n.hijos ?? []) {
      if (!esEl(h)) {
        const t = h.trim();
        if (t) out.push(t);
      } else if (!["script", "style"].includes(h.nombre)) {
        ir(h);
      }
    }
  };
  ir(nodo);
  return out.join(" ");
}

// --- jarra de cookies multi-dominio (para areaprivada + auth) -------------------------------------------------------

class Jarra {
  constructor(filas = []) {
    this.mapa = new Map();
    for (const f of filas) {
      if (!f?.name || !f?.domain) continue;
      this.mapa.set(this._clave(f.name, f.domain, f.path ?? "/"), {
        name: f.name,
        value: String(f.value ?? ""),
        domain: f.domain.toLowerCase(),
        path: f.path || "/",
        secure: Boolean(f.secure),
        expires: f.expires ?? null
      });
    }
  }

  _clave(name, domain, path) {
    return `${name}\0${domain.toLowerCase()}\0${path || "/"}`;
  }

  _dominioPermitido(dom, cfg) {
    const limpio = dom.replace(/^\./, "").toLowerCase();
    return limpio === cfg.hostApp || limpio === cfg.hostAuth || limpio === "legalitas.com";
  }

  aplicarDesde(respuesta, urlStr, cfg) {
    const hostReq = new URL(urlStr).hostname.toLowerCase();
    const cabeceras = typeof respuesta.headers.getSetCookie === "function" ? respuesta.headers.getSetCookie() : [];
    const ahora = Math.floor(Date.now() / 1000);
    for (const crudo of cabeceras) {
      const [par, ...attrs] = String(crudo).split(";").map(x => x.trim());
      const i = par.indexOf("=");
      if (i < 1) continue;
      const name = par.slice(0, i);
      const value = par.slice(i + 1);
      const a = {};
      for (const x of attrs) {
        const j = x.indexOf("=");
        if (j < 0) a[x.toLowerCase()] = "";
        else a[x.slice(0, j).toLowerCase()] = x.slice(j + 1);
      }
      let domain = hostReq;
      if (a.domain) {
        const limpio = a.domain.replace(/^\./, "").toLowerCase();
        if (!this._dominioPermitido(limpio, cfg)) continue;
        if (hostReq !== limpio && !hostReq.endsWith(`.${limpio}`)) continue;
        domain = `.${limpio}`;
      } else if (!this._dominioPermitido(domain, cfg)) {
        continue;
      }
      const path = a.path && a.path.startsWith("/") ? a.path : "/";
      let expires = null;
      if (a["max-age"] !== undefined) {
        const n = Number(a["max-age"]);
        if (!Number.isFinite(n)) continue;
        expires = ahora + Math.trunc(n);
      } else if (a.expires !== undefined) {
        const ms = Date.parse(a.expires);
        if (Number.isNaN(ms)) continue;
        expires = Math.floor(ms / 1000);
      }
      const clave = this._clave(name, domain, path);
      if (value === "" || (expires !== null && expires <= ahora)) {
        this.mapa.delete(clave);
      } else {
        this.mapa.set(clave, { name, value, domain, path, secure: a.secure !== undefined, expires });
      }
    }
  }

  cabeceraPara(urlStr) {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const ruta = u.pathname || "/";
    const ahora = Math.floor(Date.now() / 1000);
    const partes = [];
    for (const c of this.mapa.values()) {
      if (c.expires !== null && c.expires <= ahora) continue;
      const domOk = c.domain.startsWith(".")
        ? host === c.domain.slice(1) || host.endsWith(c.domain)
        : host === c.domain;
      if (!domOk) continue;
      const pathOk = c.path === "/" || ruta === c.path || ruta.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`);
      if (!pathOk) continue;
      partes.push(`${c.name}=${c.value}`);
    }
    return partes.join("; ");
  }

  filas() {
    return [...this.mapa.values()];
  }
}

// --- almacén local ~/.legalitas/sesion.json -------------------------------------------------------------------------

export function caducidadDeFilas(filas) {
  const tiempos = filas
    .filter(c => c?.name?.startsWith(SESION_COOKIE) && typeof c.expires === "number")
    .map(c => c.expires);
  return tiempos.length ? Math.min(...tiempos) : null;
}

export function cabeceraAppDeFilas(filas, hostApp = "areaprivada.legalitas.com") {
  const ahora = Math.floor(Date.now() / 1000);
  const host = hostApp.toLowerCase();
  const validas = filas.filter(c => {
    if (!c?.name || !c?.domain) return false;
    if (typeof c.expires === "number" && c.expires <= ahora) return false;
    const dom = c.domain.toLowerCase();
    return dom.startsWith(".") ? host === dom.slice(1) || host.endsWith(dom) : host === dom;
  });
  if (!validas.some(c => c.name.startsWith(SESION_COOKIE))) return null;
  return validas.map(c => `${c.name}=${c.value}`).join("; ");
}

export function leerSesionGuardada() {
  try {
    const raw = JSON.parse(readFileSync(archivoSesion(), "utf8"));
    const filas = Array.isArray(raw?.cookies) ? raw.cookies : [];
    for (const f of filas) if (f?.value) registrarSecreto(String(f.value));
    return { cookies: filas, updated_at: raw?.updated_at ?? null };
  } catch {
    return null;
  }
}

function guardarSesion(filas) {
  const ruta = archivoSesion();
  mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
  const tmp = `${ruta}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, updated_at: new Date().toISOString(), cookies: filas }, null, 2), { mode: 0o600 });
  renameSync(tmp, ruta);
}

// --- flujo HTTP Auth.js + Keycloak ----------------------------------------------------------------------------------

function urlSegura(cruda, cfg) {
  let u;
  try {
    u = new URL(cruda);
  } catch {
    throw new Fallo("Destino de autenticación inesperado; se detuvo el inicio de sesión", 1);
  }
  const permitidos = new Set([cfg.hostApp, cfg.hostAuth]);
  const puertoOk = cfg.protocolo === "http:" ? true : (u.port === "" || u.port === "443");
  if (u.protocol !== cfg.protocolo || !permitidos.has(u.hostname) || !puertoOk || u.username || u.password) {
    throw new Fallo("Destino de autenticación inesperado; se detuvo el inicio de sesión", 1);
  }
  return u.href;
}

async function pedir(jarra, metodo, urlStr, cfg, { headers = {}, datos } = {}) {
  const destino = urlSegura(urlStr, cfg);
  const cab = { "User-Agent": UA, ...headers };
  const cookie = jarra.cabeceraPara(destino);
  if (cookie) cab.Cookie = cookie;
  if (metodo === "POST") {
    cab["Content-Type"] = "application/x-www-form-urlencoded";
    if (!cab.Origin) cab.Origin = new URL(destino).origin;
  }
  let r;
  try {
    r = await fetch(destino, {
      method: metodo,
      headers: cab,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
      body: metodo === "POST" ? new URLSearchParams(datos ?? {}).toString() : undefined
    });
  } catch {
    throw new Fallo("Fallo de conexión HTTP durante la autenticación", 3);
  }
  jarra.aplicarDesde(r, destino, cfg);
  return { r, url: destino };
}

async function seguir(jarra, inicial, cfg) {
  let { r, url } = inicial;
  for (let i = 0; i < MAX_REDIRECTS; i++) {
    if (![301, 302, 303, 307, 308].includes(r.status)) {
      if (r.status < 200 || r.status >= 300) {
        await r.body?.cancel();
        throw new Fallo(`Legálitas devolvió HTTP ${r.status} durante el inicio de sesión`, 1);
      }
      const texto = await r.text();
      return { url, status: r.status, texto };
    }
    const loc = r.headers.get("location");
    await r.body?.cancel();
    if (!loc) throw new Fallo("Redirección sin cabecera Location durante el inicio de sesión", 1);
    const sig = urlSegura(new URL(loc, url).href, cfg);
    ({ r, url } = await pedir(jarra, "GET", sig, cfg));
  }
  throw new Fallo("Demasiadas redirecciones al iniciar sesión", 1);
}

async function iniciarSignin(jarra, cfg) {
  const { r: rCsrf } = await pedir(jarra, "GET", `${cfg.baseApp}/api/auth/csrf`, cfg, { headers: { Accept: "application/json" } });
  if (rCsrf.status !== 200) {
    await rCsrf.body?.cancel();
    throw new Fallo(`No se pudo obtener el token CSRF (HTTP ${rCsrf.status})`, 1);
  }
  const csrfJson = await rCsrf.json().catch(() => null);
  if (!csrfJson?.csrfToken) throw new Fallo("La respuesta de /api/auth/csrf no contiene csrfToken", 1);

  const { r: rSign } = await pedir(jarra, "POST", `${cfg.baseApp}/api/auth/signin/keycloak`, cfg, {
    headers: {
      "X-Auth-Return-Redirect": "1",
      Origin: cfg.baseApp,
      Referer: `${cfg.baseApp}/api/auth/login`,
      Accept: "application/json"
    },
    datos: { csrfToken: csrfJson.csrfToken, callbackUrl: `${cfg.baseApp}${CHAT}` }
  });
  if (rSign.status !== 200) {
    await rSign.body?.cancel();
    throw new Fallo(`No se pudo iniciar el flujo OAuth con Keycloak (HTTP ${rSign.status})`, 1);
  }
  const signJson = await rSign.json().catch(() => null);
  if (!signJson?.url) throw new Fallo("Auth.js no devolvió la URL de redirección a Keycloak", 1);

  const destino = urlSegura(signJson.url, cfg);
  return seguir(jarra, await pedir(jarra, "GET", destino, cfg), cfg);
}

async function localizarFormulario(jarra, cfg) {
  const pagina = await iniciarSignin(jarra, cfg);
  const arbol = analizarHtml(pagina.texto);
  const form = buscar(arbol, e =>
    e.nombre === "form"
    && buscar(e, i => i.nombre === "input" && i.attrs.name === "password").length > 0
    && buscar(e, i => i.nombre === "input" && i.attrs.name === "username").length > 0
  )[0];
  if (!form) {
    throw new Fallo("No se recibió el formulario esperado. Puede requerir verificación interactiva (usa `legalitas login --cookie`).", 1);
  }
  const action = urlSegura(new URL(form.attrs.action || "", pagina.url).href, cfg);
  if (new URL(action).hostname !== cfg.hostAuth) {
    throw new Fallo("El formulario no pertenece al servidor de identidad esperado", 1);
  }
  const campos = {};
  for (const inp of buscar(form, i => i.nombre === "input" && (i.attrs.type ?? "").toLowerCase() === "hidden" && i.attrs.name)) {
    campos[inp.attrs.name] = inp.attrs.value ?? "";
  }
  return { action, campos };
}

async function omitirOnboardingConocido(jarra, html, cfg) {
  const arbol = analizarHtml(html);
  const link = buscar(arbol, e =>
    e.nombre === "a" && e.attrs.href === CHAT && e.attrs.onclick === "handleOnboardingClick()"
  )[0];
  const esperado = "document.cookie = 'onboardingComplete=true; path=/; max-age=31536000; SameSite=Lax'";
  const scripts = buscar(arbol, e => e.nombre === "script" && !e.attrs.src).map(s => s.hijos.join(""));
  if (!link || textoPlano(link) !== "Omitir" || !scripts.some(s => s.includes(esperado))) {
    throw new Fallo("Legálitas requiere completar la configuración inicial desde el navegador (o usa `legalitas login --cookie`).", 1);
  }
  const exp = Math.floor(Date.now() / 1000) + 31536000;
  jarra.mapa.set(jarra._clave("onboardingComplete", cfg.hostApp, "/"), {
    name: "onboardingComplete",
    value: "true",
    domain: cfg.hostApp,
    path: "/",
    secure: false,
    expires: exp
  });
}

async function verificarAccesoChat(jarra, cfg) {
  const { r } = await pedir(jarra, "GET", `${cfg.baseApp}${CHAT}`, cfg, { headers: { Accept: "text/html" } });
  if (r.status !== 200) {
    await r.body?.cancel();
    throw new Fallo(`No se pudo verificar el chat autenticado (HTTP ${r.status}); la sesión no se guarda`, 1);
  }
  const html = await r.text();
  const arbol = analizarHtml(html);
  const ok = buscar(arbol, e => e.attrs.id === "chat-input" || e.attrs.id === "digital-lawyer-list").length > 0;
  if (!ok) {
    throw new Fallo("No se pudo verificar el chat autenticado; la sesión no se guarda", 1);
  }
}

async function completarSignin(jarra, pagina, cfg) {
  const u = new URL(pagina.url);
  if (u.hostname === cfg.hostApp && u.pathname === "/onboarding") {
    await omitirOnboardingConocido(jarra, pagina.texto, cfg);
    await verificarAccesoChat(jarra, cfg);
    return;
  }
  const arbol = analizarHtml(pagina.texto);
  const pidePass = buscar(arbol, e => e.nombre === "input" && (e.attrs.type ?? "").toLowerCase() === "password").length > 0;
  if (u.hostname !== cfg.hostApp || pidePass) {
    throw new Fallo("El inicio de sesión no se completó. No se reintenta: revisa credenciales o verificación adicional.", 1);
  }
  await verificarAccesoChat(jarra, cfg);
}

// --- lectura oculta por TTY -----------------------------------------------------------------------------------------

function leerOculto(pregunta) {
  if (!process.stdin.isTTY) {
    throw new Fallo("`legalitas login` requiere una terminal interactiva (o usa `legalitas login --cookie` por stdin)", 2);
  }
  return new Promise((resolve, reject) => {
    process.stderr.write(pregunta);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const limpiar = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
    };
    const onData = ch => {
      for (const c of ch) {
        if (c === "\u0003") {
          limpiar();
          process.stderr.write("\n");
          reject(new Fallo("Cancelado por el usuario", 130));
          return;
        }
        if (c === "\r" || c === "\n") {
          limpiar();
          process.stderr.write("\n");
          resolve(buf);
          return;
        }
        if (c === "\u007f" || c === "\b") {
          buf = buf.slice(0, -1);
        } else if (c >= " ") {
          buf += c;
        }
      }
    };
    stdin.on("data", onData);
  });
}

function formatearFecha(tsSeg) {
  if (!tsSeg) return "sin caducidad conocida";
  return new Date(tsSeg * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

// --- comandos exportados --------------------------------------------------------------------------------------------

export async function _loginConCredenciales(username, password) {
  const cfg = entornos();
  const jarra = new Jarra();
  const { action, campos } = await localizarFormulario(jarra, cfg);
  registrarSecreto(password);
  const res = await pedir(jarra, "POST", action, cfg, { datos: { ...campos, username, password } });
  const pagina = await seguir(jarra, res, cfg);
  await completarSignin(jarra, pagina, cfg);
  const filas = jarra.filas();
  if (!cabeceraAppDeFilas(filas, cfg.hostApp)) {
    throw new Fallo("Legálitas no devolvió la cookie de sesión esperada; no se guarda nada", 1);
  }
  guardarSesion(filas);
  return { ruta: archivoSesion(), caduca: caducidadDeFilas(filas) };
}

export async function login(op = {}) {
  const cfg = entornos();
  if (op.cookie) {
    const cruda = (process.stdin.isTTY ? await leerOculto("Cabecera Cookie de areaprivada.legalitas.com (oculta): ") : leerStdin()).trim();
    if (!cruda) throw new Fallo("falta la cabecera Cookie", 2);
    registrarSecreto(cruda);
    const filas = [];
    for (const p of cruda.split(/;\s*/).filter(Boolean)) {
      const i = p.indexOf("=");
      if (i < 1) throw new Fallo("la cabecera Cookie no tiene formato nombre=valor; …", 2);
      filas.push({ name: p.slice(0, i), value: p.slice(i + 1), domain: cfg.hostApp, path: "/", secure: true, expires: null });
    }
    const jarra = new Jarra(filas);
    const { r } = await pedir(jarra, "GET", `${cfg.baseApp}${CHAT}`, cfg, { headers: { Accept: "text/html" } });
    if (r.status !== 200) {
      await r.body?.cancel();
      throw new Fallo(`La cookie no da acceso al chat (HTTP ${r.status}); no se guarda`, 1);
    }
    const html = await r.text();
    if (!conversaciones(html)) {
      throw new Fallo("La cookie no permite leer el historial del chat; no se guarda", 1);
    }
    guardarSesion(jarra.filas());
    console.log(`Sesión verificada y guardada en ${archivoSesion()} (permisos 0600).`);
    return 0;
  }

  const jarra = new Jarra();
  const { action, campos } = await localizarFormulario(jarra, cfg);
  if (op.probe) {
    console.log("Flujo HTTP verificado: formulario de usuario y contraseña localizado (no se enviaron credenciales).");
    return 0;
  }
  const username = await leerOculto("DNI/NIE/CIF (oculto): ");
  const password = await leerOculto("Contraseña de Legálitas (oculta): ");
  if (!username.trim() || !password) throw new Fallo("faltan credenciales", 2);
  registrarSecreto(password);
  const res = await pedir(jarra, "POST", action, cfg, { datos: { ...campos, username, password } });
  const pagina = await seguir(jarra, res, cfg);
  await completarSignin(jarra, pagina, cfg);
  const filas = jarra.filas();
  if (!cabeceraAppDeFilas(filas, cfg.hostApp)) {
    throw new Fallo("Legálitas no devolvió la cookie de sesión esperada; no se guarda nada", 1);
  }
  guardarSesion(filas);
  const exp = caducidadDeFilas(filas);
  console.log(`Sesión verificada y guardada en ${archivoSesion()} (válida hasta ${formatearFecha(exp)}). La contraseña no se ha guardado.`);
  return 0;
}

export async function renovar(op = {}) {
  const cfg = entornos();
  const guardada = leerSesionGuardada();
  if (!guardada?.cookies?.length) {
    throw new Fallo("No hay sesión guardada en ~/.legalitas/sesion.json. Ejecuta primero `legalitas login`.", 1);
  }
  const dias = op.dias ?? 10;
  const ahora = Math.floor(Date.now() / 1000);
  const expActual = caducidadDeFilas(guardada.cookies);
  if (!op.forzar && expActual && expActual - ahora > dias * 86400) {
    console.log(`La sesión vale hasta ${formatearFecha(expActual)}; no hace falta renovarla (usa --forzar para renovar ahora).`);
    return 0;
  }
  // Conservamos las cookies de Keycloak/WAF y descartamos la sesión vieja de Auth.js para forzar renovación SSO.
  const jarra = new Jarra(guardada.cookies.filter(c => !c.name.startsWith(SESION_COOKIE)));
  const pagina = await iniciarSignin(jarra, cfg);
  if (new URL(pagina.url).hostname !== cfg.hostApp) {
    throw new Fallo("Keycloak ya no tiene la sesión abierta: vuelve a entrar con `legalitas login`.", 1);
  }
  await completarSignin(jarra, pagina, cfg);
  const filas = jarra.filas();
  const expNueva = caducidadDeFilas(filas);
  if (!cabeceraAppDeFilas(filas, cfg.hostApp) || (expNueva !== null && expNueva <= ahora)) {
    throw new Fallo("Legálitas no devolvió una sesión nueva; no se guarda nada", 1);
  }
  guardarSesion(filas);
  console.log(`Sesión renovada sin contraseña; válida hasta ${formatearFecha(expNueva)}.`);
  return 0;
}

export function logout(op = {}) {
  const rutas = [archivoSesion()];
  if (op.limpiar) rutas.push(join(dirEstado(), "estado.json"));
  let borrados = 0;
  for (const r of rutas) {
    try {
      unlinkSync(r);
      borrados++;
    } catch (e) {
      if (e.code !== "ENOENT") throw new Fallo(`no pude borrar ${r} (${e.code ?? e.message})`, 1);
    }
  }
  console.log(borrados ? "Sesión local borrada." : "No había ninguna sesión local guardada.");
  return 0;
}
