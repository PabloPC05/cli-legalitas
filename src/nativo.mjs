// Cliente HTTP del asistente de IA de Legálitas (areaprivada.legalitas.com/digital-lawyer), sin dependencias.
//
// La sesión se entrega como valor de cabecera `Cookie` en `LEGALITAS_SESION` (o en un archivo `0600` indicado en
// `LEGALITAS_SESION_ARCHIVO`). La CLI nunca guarda credenciales de acceso ni realiza login automático.
// Si Legálitas devuelve cookies nuevas de sesión (`Set-Cookie`) y se ha configurado `LEGALITAS_ROTADAS_DIR`, se dejan
// ahí en archivos `<VARIABLE>.<id>.rotada` para que un gestor externo las mezcle en el almacén de sesión.
//
// `LEGALITAS_BASE` solo sirve para pruebas locales (http://127.0.0.1[:puerto] o http://localhost[:puerto]).

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Fallo, enUnaLinea, imprimirJson, plano, registrarSecreto } from "./lib/cli.mjs";

const VARIABLE = "LEGALITAS_SESION";
const BASE_REAL = "https://areaprivada.legalitas.com";
const CHAT = "/digital-lawyer";
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SESION_PREFIX = "__Secure-authjs.session-token";
// Solo cookies de Auth.js de areaprivada.legalitas.com (nunca cookies del cortafuegos ni de otros subdominios).
const COOKIE_DE_SESION = /^(?:__Secure-authjs\.|__Host-authjs\.)/;
const MAX_RESPUESTA = 2_000_000;

export const dirEstado = () => process.env.LEGALITAS_ESTADO_DIR || join(process.env.HOME || ".", ".legalitas");

function extraerDeJsonSesion(obj, hostApp) {
  const filas = Array.isArray(obj?.cookies) ? obj.cookies : [];
  const ahora = Math.floor(Date.now() / 1000);
  const host = hostApp.toLowerCase();
  const tiempos = filas
    .filter(c => c?.name?.startsWith(SESION_PREFIX) && typeof c.expires === "number")
    .map(c => c.expires);
  const caduca = tiempos.length ? Math.min(...tiempos) : null;
  if (caduca !== null && caduca <= ahora) {
    throw new Fallo("La sesión guardada ha caducado. Ejecuta `legalitas renovar` o `legalitas login`.", 1);
  }
  const validas = filas.filter(c => {
    if (!c?.name || !c?.domain) return false;
    if (typeof c.expires === "number" && c.expires <= ahora) return false;
    const dom = c.domain.toLowerCase();
    return dom.startsWith(".") ? host === dom.slice(1) || host.endsWith(dom) : host === dom;
  });
  if (!validas.some(c => c.name.startsWith(SESION_PREFIX))) {
    throw new Fallo("La sesión guardada no contiene cookies válidas. Ejecuta `legalitas login`.", 1);
  }
  return { valor: validas.map(c => `${c.name}=${c.value}`).join("; "), caduca };
}

function leerSesionCruda() {
  const hostApp = new URL(base()).hostname;
  if (process.env[VARIABLE]) {
    registrarSecreto(process.env[VARIABLE]);
    return { valor: process.env[VARIABLE], origen: "env", caduca: null };
  }
  const archivo = process.env.LEGALITAS_SESION_ARCHIVO;
  if (archivo) {
    let contenido;
    try {
      contenido = readFileSync(archivo, "utf8").trim();
    } catch (e) {
      throw new Fallo(`no pude leer LEGALITAS_SESION_ARCHIVO (${e.code ?? e.message})`, 2);
    }
    if (contenido.startsWith("{")) {
      const { valor, caduca } = extraerDeJsonSesion(JSON.parse(contenido), hostApp);
      registrarSecreto(valor);
      return { valor, origen: "archivo", caduca };
    }
    registrarSecreto(contenido);
    return { valor: contenido, origen: "archivo", caduca: null };
  }
  const local = join(dirEstado(), "sesion.json");
  let raw;
  try {
    raw = JSON.parse(readFileSync(local, "utf8"));
  } catch {
    return null;
  }
  const { valor, caduca } = extraerDeJsonSesion(raw, hostApp);
  registrarSecreto(valor);
  return { valor, origen: "sesion", caduca };
}

export function haySesion() {
  return Boolean(leerSesionCruda()?.valor);
}

function base() {
  const b = process.env.LEGALITAS_BASE;
  if (!b) return BASE_REAL;
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(b)) {
    throw new Fallo("LEGALITAS_BASE solo admite http://127.0.0.1[:puerto] (es para pruebas)", 2);
  }
  return b;
}

const uid = v => {
  if (!UUID.test(String(v ?? ""))) throw new Fallo("El identificador debe ser un UUID válido", 2);
  return String(v).toLowerCase();
};

// --- HTML (analizador mínimo para el historial, los mensajes y el formulario del chat) ------------------------------

const VOID = new Set(["input", "br", "img", "hr", "meta", "link", "area", "base", "col", "embed", "source", "track", "wbr"]);
const CRUDO = new Set(["script", "style", "textarea", "title"]);
const ENTIDADES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ",
  uuml: "ü", Uuml: "Ü", ccedil: "ç", Ccedil: "Ç",
  iexcl: "¡", iquest: "¿", hellip: "…", ndash: "–", mdash: "—",
  laquo: "«", raquo: "»", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
  euro: "€", ordm: "º", ordf: "ª", sect: "§", bull: "•",
  copy: "©", reg: "®", trade: "™", deg: "°", plusmn: "±", sup2: "²", sup3: "³", middot: "·", para: "¶"
};

function decodificar(t) {
  return t.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z0-9]+));/g, (m, d, h, n) => {
    try {
      if (d) return String.fromCodePoint(Number(d));
      if (h) return String.fromCodePoint(parseInt(h, 16));
    } catch {
      return m;
    }
    return ENTIDADES[n] ?? m;
  });
}

/** HTML → árbol { nombre, attrs, hijos } (los textos son cadenas). */
export function analizarHtml(html) {
  const raiz = { nombre: "#raiz", attrs: {}, hijos: [] };
  const pila = [raiz];
  const actual = () => pila[pila.length - 1];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/([A-Za-z][^\s>/]*)\s*>|<([A-Za-z][^\s>/]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g;
  let pos = 0;
  let m;
  const texto = fin => {
    if (fin > pos) actual().hijos.push(decodificar(html.slice(pos, fin)));
  };
  while ((m = re.exec(html))) {
    texto(m.index);
    pos = re.lastIndex;
    if (m[1]) {
      const n = m[1].toLowerCase();
      for (let i = pila.length - 1; i > 0; i--) {
        if (pila[i].nombre === n) {
          pila.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const nombre = m[2].toLowerCase();
      const attrs = {};
      for (const a of m[3].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        attrs[a[1].toLowerCase()] = decodificar(a[2] ?? a[3] ?? a[4] ?? "");
      }
      const el = { nombre, attrs, hijos: [] };
      actual().hijos.push(el);
      if (VOID.has(nombre) || m[4] === "/") continue;
      if (CRUDO.has(nombre)) {
        const cierre = new RegExp(`</${nombre}\\s*>`, "gi");
        cierre.lastIndex = pos;
        const c = cierre.exec(html);
        const contenido = c ? html.slice(pos, c.index) : html.slice(pos);
        if (contenido) el.hijos.push(nombre === "textarea" || nombre === "title" ? decodificar(contenido) : contenido);
        pos = c ? cierre.lastIndex : html.length;
        re.lastIndex = pos;
        continue;
      }
      pila.push(el);
    }
  }
  texto(html.length);
  return raiz;
}

const esEl = n => typeof n === "object" && n !== null;
function* recorrer(nodo) {
  for (const h of nodo.hijos ?? []) {
    if (esEl(h)) {
      yield h;
      yield* recorrer(h);
    }
  }
}
const clases = el => (el.attrs.class ?? "").split(/\s+/).filter(Boolean);
const buscar = (nodo, f) => [...recorrer(nodo)].filter(f);

function textos(nodo, ignorar = new Set()) {
  const salida = [];
  const ir = n => {
    for (const h of n.hijos ?? []) {
      if (!esEl(h)) {
        const t = h.trim();
        if (t) salida.push(t);
      } else if (!["script", "style"].includes(h.nombre) && !ignorar.has(h.nombre)) {
        ir(h);
      }
    }
  };
  ir(nodo);
  return salida;
}

export function mensajes(html) {
  const salida = [];
  for (const n of buscar(analizarHtml(html), e => clases(e).includes("chat-message") && e.attrs.id !== undefined)) {
    const id = n.attrs.id;
    if (!id.startsWith("chat-message-") && !UUID.test(id)) continue;
    const contenido = buscar(n, e => clases(e).includes("chat-text-message-content"))[0];
    if (!contenido) continue;
    const texto = textos(contenido, new Set(["script", "style", "iframe"])).join("\n");
    if (texto) salida.push({ message_id: id, role: clases(n).includes("chat-message-user") ? "user" : "assistant", text: texto });
  }
  return salida;
}

export function conversaciones(html) {
  const arbol = analizarHtml(html);
  const lista = buscar(arbol, e => e.attrs.id === "digital-lawyer-list")[0];
  if (!lista) return null;
  const salida = [];
  for (const n of buscar(lista, e => clases(e).includes("digital-lawyer-item") && e.attrs["hx-get"] !== undefined)) {
    const m = /^\/htmx\/digital-lawyer\/chat\/([0-9a-fA-F-]{36})$/.exec(n.attrs["hx-get"]);
    if (m && UUID.test(m[1])) salida.push({ conversation_id: m[1].toLowerCase(), title: textos(n).join(" ") });
  }
  return salida;
}

export function formulario(html) {
  const form = buscar(analizarHtml(html), e => e.nombre === "form" && e.attrs.id === "chat-input-form")[0];
  if (!form || !buscar(form, e => e.nombre === "textarea" && e.attrs.name === "text").length) {
    throw new Fallo("La respuesta no contiene el formulario esperado del chat", 1);
  }
  const campos = {};
  for (const i of buscar(form, e => e.nombre === "input" && e.attrs.name)) campos[i.attrs.name] = i.attrs.value ?? "";
  return campos;
}

const pideContrasena = html => buscar(analizarHtml(html), e => e.nombre === "input" && (e.attrs.type ?? "").toLowerCase() === "password").length > 0;

// --- cookies nuevas -------------------------------------------------------------------------------------------------

const rotadas = [];
let jarra = null;
let opaco = false;
let jarraLista = false;
let sesionCruda = "";

let sesionInfo = null;

export function _reiniciar() {
  rotadas.length = 0;
  jarra = null;
  opaco = false;
  jarraLista = false;
  sesionCruda = "";
  sesionInfo = null;
}

function prepararJarra() {
  if (jarraLista) return;
  jarraLista = true;
  sesionInfo = leerSesionCruda();
  sesionCruda = sesionInfo?.valor ?? "";
  if (!sesionCruda) {
    throw new Fallo("falta la sesión: ejecuta `legalitas login` o configura LEGALITAS_SESION / LEGALITAS_SESION_ARCHIVO", 2);
  }
  const partes = sesionCruda.split("; ").filter(Boolean);
  if (partes.length && partes.every(p => /^[^=;\s]+=[^;]*$/.test(p))) {
    jarra = new Map(partes.map(p => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
  }
}

const cabeceraCookie = () => (jarra ? [...jarra].map(([n, v]) => `${n}=${v}`).join("; ") : sesionCruda);

const DOMINIOS_DE_COOKIE = new Set(["areaprivada.legalitas.com", "legalitas.com"]);
const sirveLaRuta = p => p === "/" || [CHAT, "/htmx/", "/chat/"].some(ruta => ruta.startsWith(p));

/** Analiza un `Set-Cookie` según RFC 6265 (Max-Age prevalece sobre Expires; valida dominio y path). */
function analizarSetCookie(crudo) {
  const [par, ...attrs] = String(crudo ?? "").split(";").map(x => x.trim());
  const i = par.indexOf("=");
  if (i < 1) return null;
  const nombre = par.slice(0, i);
  const valor = par.slice(i + 1);
  const a = {};
  for (const x of attrs) {
    const j = x.indexOf("=");
    if (j < 0) a[x.toLowerCase()] = "";
    else a[x.slice(0, j).toLowerCase()] = x.slice(j + 1);
  }
  if (a.domain !== undefined && !DOMINIOS_DE_COOKIE.has(a.domain.replace(/^\./, "").toLowerCase())) return null;
  if (a.path !== undefined && (!a.path.startsWith("/") || !sirveLaRuta(a.path))) return null;
  let muerta = valor === "";
  if (a["max-age"] !== undefined) {
    const n = Number(a["max-age"]);
    muerta = muerta || (Number.isFinite(n) && n <= 0);
  } else if (a.expires !== undefined) {
    muerta = muerta || Date.parse(a.expires) <= Date.now();
  }
  return { nombre, valor, muerta };
}

function aplicarSetCookie(crudo) {
  const c = analizarSetCookie(crudo);
  if (!c) return;
  if (c.muerta) jarra.delete(c.nombre);
  else jarra.set(c.nombre, c.valor);
}

function apuntarCookies(respuesta) {
  const cabeceras = typeof respuesta.headers.getSetCookie === "function" ? respuesta.headers.getSetCookie() : [];
  const nuevas = cabeceras.filter(c => COOKIE_DE_SESION.test(c) && analizarSetCookie(c) !== null);
  rotadas.push(...nuevas);
  if (jarra) {
    const trozos = new Set(
      nuevas
        .map(c => analizarSetCookie(c))
        .filter(c => c && !c.muerta && c.nombre.startsWith("__Secure-authjs.session-token"))
        .map(c => c.nombre)
    );
    if (trozos.size) {
      for (const n of [...jarra.keys()]) {
        if (n.startsWith("__Secure-authjs.session-token") && !trozos.has(n)) jarra.delete(n);
      }
    }
    for (const c of cabeceras) aplicarSetCookie(c);
  } else if (nuevas.length) {
    opaco = true;
  }
}

/** Si Legálitas renovó cookies de sesión y `LEGALITAS_ROTADAS_DIR` está configurado, las deja allí para un gestor externo. */
function dejarRotadas() {
  if (!rotadas.length) return;
  const dir = process.env.LEGALITAS_ROTADAS_DIR;
  if (!dir) {
    rotadas.length = 0;
    return;
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
    const tmp = join(dir, `${VARIABLE}.${id}.tmp`);
    writeFileSync(tmp, JSON.stringify({ cookies: rotadas.slice(-32) }), { mode: 0o600 });
    renameSync(tmp, join(dir, `${VARIABLE}.${id}.rotada`));
    process.stderr.write("legalitas: Legálitas renovó la sesión; las cookies nuevas se dejaron en LEGALITAS_ROTADAS_DIR\n");
  } catch (e) {
    process.stderr.write(`legalitas: Legálitas renovó la sesión y no pude guardar las cookies nuevas (${e.code ?? e.message}); puede que haya que volver a iniciar sesión.\n`);
  }
  rotadas.length = 0;
}

// --- HTTP -----------------------------------------------------------------------------------------------------------

async function peticion(metodo, ruta, datos, htmx = true) {
  if (!ruta.startsWith("/") || ruta.startsWith("//")) throw new Fallo("Ruta no permitida", 1);
  const B = base();
  prepararJarra();
  if (opaco) {
    const f = new Fallo("Legálitas renovó la sesión a mitad de esta orden y este valor de sesión no se puede actualizar: no se envía nada más con la sesión vieja. Repite la orden.", 1);
    f.sinEnviar = true;
    throw f;
  }
  const cab = {
    Accept: "text/html",
    Referer: B + CHAT,
    Cookie: cabeceraCookie(),
    "User-Agent": "python-httpx/0.28.1"
  };
  if (htmx) Object.assign(cab, { "HX-Request": "true", "HX-Target": "chat-messages", "HX-Current-URL": B + CHAT });
  if (metodo === "POST") {
    cab.Origin = B;
    cab["Content-Type"] = "application/x-www-form-urlencoded";
  }
  let r;
  try {
    r = await fetch(B + ruta, {
      method: metodo,
      headers: cab,
      redirect: "manual",
      signal: AbortSignal.timeout(90_000),
      body: metodo === "POST" ? new URLSearchParams(datos ?? {}).toString() : undefined
    });
  } catch {
    throw new Fallo("Fallo de conexión HTTP; no se reintenta automáticamente", 3);
  }
  if ([401, 403].includes(r.status) || (r.status >= 300 && r.status < 400) || r.status === 0 || r.headers.get("HX-Redirect")) {
    await r.body?.cancel();
    throw new Fallo("La sesión no permite continuar: acceso denegado, caducado o redirección. No se reintenta.", 1);
  }
  if (r.status !== 200) {
    await r.body?.cancel();
    throw new Fallo(`Legálitas devolvió HTTP ${r.status}; no se reintenta.`, 1);
  }
  apuntarCookies(r);
  const trozos = [];
  let tam = 0;
  try {
    for await (const t of r.body ?? []) {
      tam += t.length;
      if (tam > MAX_RESPUESTA) throw new Fallo("Respuesta demasiado grande", 1);
      trozos.push(t);
    }
  } catch (e) {
    if (e instanceof Fallo) throw e;
    throw new Fallo("Fallo de conexión HTTP al leer la respuesta; no se reintenta automáticamente", 3);
  }
  const html = Buffer.concat(trozos).toString("utf8");
  if (pideContrasena(html)) {
    throw new Fallo("Es necesario iniciar sesión de nuevo (la sesión de Legálitas ya no vale)", 1);
  }
  return html;
}

async function listaDeHilos() {
  const html = await peticion("GET", CHAT, undefined, false);
  const lista = conversaciones(html);
  if (!lista) throw new Fallo("No se reconoce el historial: revisa sesión, avisos o cambios en la web", 1);
  return lista;
}

// --- estado local: envíos (idempotencia) e hilos creados aún sin mensajes -------------------------------------------

const archivoEstado = () => join(dirEstado(), "estado.json");

function leerEstado() {
  try {
    const e = JSON.parse(readFileSync(archivoEstado(), "utf8"));
    return { envios: e.envios ?? {}, hilos: e.hilos ?? {} };
  } catch {
    return { envios: {}, hilos: {} };
  }
}

function guardarEstado(e) {
  const ahora = Date.now();
  for (const [k, v] of Object.entries(e.hilos)) if (ahora - v.ts > 86_400_000) delete e.hilos[k];
  for (const [k, v] of Object.entries(e.envios)) if (ahora - v.ts > 30 * 86_400_000) delete e.envios[k];
  const ruta = archivoEstado();
  mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
  const tmp = `${ruta}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(e), { mode: 0o600 });
  renameSync(tmp, ruta);
}

/** Cerrojo local con UUID de propietario para evitar solapar operaciones de escritura. */
async function conCerrojo(fn) {
  const ruta = join(dirname(archivoEstado()), "cerrojo");
  mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
  const dueno = randomUUID();
  for (let intento = 0; ; intento++) {
    try {
      writeFileSync(ruta, dueno, { flag: "wx", mode: 0o600 });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let viejo = false;
      try {
        viejo = Date.now() - statSync(ruta).mtimeMs > 300_000;
      } catch {
        /* ya no está */
      }
      if (viejo) {
        try {
          unlinkSync(ruta);
        } catch {
          /* otro lo quitó */
        }
        continue;
      }
      if (intento >= 15) throw new Fallo("Hay otra operación de Legálitas en curso. Espera antes de reintentar.", 1);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      if (readFileSync(ruta, "utf8") === dueno) unlinkSync(ruta);
    } catch {
      /* ya no está, o ya pertenece a otro proceso */
    }
  }
}

const huella = args => createHash("sha256").update(JSON.stringify(args)).digest("hex");

function reservar(idEnvio, args) {
  const e = leerEstado();
  const previo = e.envios[idEnvio];
  const h = huella(args);
  if (previo) {
    if (previo.digest !== h) throw new Fallo("request_id ya utilizado con otros argumentos", 1);
    return { duplicado: previo };
  }
  e.envios[idEnvio] = { digest: h, status: "possibly_sent", ts: Date.now() };
  guardarEstado(e);
  return { duplicado: null };
}

function terminar(idEnvio, status, hilo) {
  const e = leerEstado();
  e.envios[idEnvio] = { ...(e.envios[idEnvio] ?? { digest: "", ts: Date.now() }), status, ...(hilo ? { conversation_id: hilo } : {}) };
  guardarEstado(e);
}

// --- operaciones ----------------------------------------------------------------------------------------------------

const rol = r => (r === "user" ? "Usuario" : "IA");

export function mostrarMensajes(lista, max) {
  for (const m of lista) {
    const t = String(m.text ?? "");
    console.log(`${rol(m.role)}: ${max && t.length > max ? `${t.slice(0, max)} […]` : t}`);
    console.log("");
  }
}

async function leerHilo(id) {
  const creado = leerEstado().hilos[id];
  if (creado && !creado.sent) return "";
  if (!creado && !(await listaDeHilos()).some(c => c.conversation_id === id)) {
    throw new Fallo("La conversación no aparece en el historial cargado de esta cuenta", 1);
  }
  return peticion("GET", `/htmx/digital-lawyer/chat/${id}`);
}

const falloEnvio = (v, hilo) => new Fallo(
  `${v.status === "not_resent" ? "Este envío ya se hizo antes y no se repite" : "No se sabe si salió"}${hilo ? ` (hilo ${hilo})` : ""}. ${v.instruction ?? "Lee el hilo antes de reenviar."}${v.reason ? ` (${v.reason})` : ""}`,
  1
);
const INSTRUCCION = "Puede haberse enviado. Lee el hilo; no reenvíes automáticamente.";

async function crearHilo(idEnvio) {
  const { duplicado } = reservar(idEnvio, ["create"]);
  if (duplicado) {
    throw falloEnvio({ status: "not_resent", instruction: "Lee el hilo antes de cualquier nuevo envío. No cambies de UUID para repetir a ciegas." }, duplicado.conversation_id);
  }
  const html = await peticion("GET", "/htmx/digital-lawyer/chat/new");
  const campos = formulario(html);
  const m = /const\s+conversationId\s*=\s*["']([0-9a-fA-F-]{36})["']/.exec(html);
  if (!m) throw falloEnvio({ status: "delivery_unknown", instruction: "Comprueba el historial antes de crear otro hilo" });
  const id = uid(m[1]);
  const e = leerEstado();
  e.hilos[id] = { fields: campos, sent: false, ts: Date.now() };
  guardarEstado(e);
  terminar(idEnvio, "created", id);
  return id;
}

async function enviarPregunta(hilo, texto, idEnvio) {
  hilo = uid(hilo);
  idEnvio = uid(idEnvio);
  if (!texto.trim() || texto.length > 12000) throw new Fallo("La pregunta debe tener entre 1 y 12000 caracteres", 2);
  const creado = leerEstado().hilos[hilo];
  const campos = creado && !creado.sent ? { ...creado.fields } : formulario(await leerHilo(hilo));
  campos.text = texto;
  const { duplicado } = reservar(idEnvio, ["ask", hilo, texto]);
  if (duplicado) {
    throw falloEnvio({ status: "not_resent", instruction: "Lee el hilo antes de cualquier nuevo envío. No cambies de UUID para repetir a ciegas." }, duplicado.conversation_id ?? hilo);
  }
  let enviado = false;
  try {
    if (creado) {
      const e = leerEstado();
      e.hilos[hilo] = { ...creado, sent: true };
      guardarEstado(e);
    }
    await peticion("POST", "/chat/chat-message", campos);
    enviado = true;
    const html = await peticion("POST", `/digital-lawyer/message/${hilo}`, campos);
    const respuestas = mensajes(html).filter(m => m.role === "assistant");
    if (!respuestas.length) throw new Fallo("La respuesta no contiene un mensaje de la IA reconocible", 1);
    terminar(idEnvio, "response_received", hilo);
    if (creado) {
      const e = leerEstado();
      delete e.hilos[hilo];
      guardarEstado(e);
    }
    return respuestas;
  } catch (e) {
    if (!(e instanceof Fallo)) throw e;
    if (e.sinEnviar && !enviado) {
      const est = leerEstado();
      delete est.envios[idEnvio];
      if (creado) est.hilos[hilo] = { ...creado, sent: false };
      guardarEstado(est);
      throw e;
    }
    throw falloEnvio({ status: "delivery_unknown", instruction: INSTRUCCION, reason: e.message }, hilo);
  }
}

/** Ejecuta una orden contra Legálitas. Devuelve el código de salida. */
export async function ejecutarOrden(orden, pos, op) {
  try {
    return await ordenes(orden, pos, op);
  } finally {
    dejarRotadas();
  }
}

async function ordenes(orden, pos, op) {
  switch (orden) {
    case "estado": {
      await listaDeHilos();
      const caduca = sesionInfo?.caduca ?? null;
      const dias = caduca ? Math.max(0, Math.round(((caduca * 1000 - Date.now()) / 86_400_000) * 10) / 10) : null;
      if (op.json) {
        return imprimirJson({
          authenticated: true,
          source: sesionInfo?.origen ?? "env",
          ...(caduca ? { expires_at: new Date(caduca * 1000).toISOString(), days_left: dias } : {})
        });
      }
      const extra = caduca ? ` (caduca en ~${dias} días)` : "";
      console.log(`sesión de Legálitas: vale${extra}`);
      return 0;
    }
    case "lista": {
      const todos = await listaDeHilos();
      const hilos = op.limite ? todos.slice(0, op.limite) : todos;
      if (op.json) return imprimirJson(hilos);
      for (const h of hilos) console.log(`${h.conversation_id} · ${enUnaLinea(h.title, 100)}`);
      if (!hilos.length) process.stderr.write("legalitas: no hay hilos\n");
      return 0;
    }
    case "buscar": {
      const aguja = plano(pos.join(" ").trim());
      if (!aguja) throw new Fallo("uso: legalitas buscar <texto> [--limite N] [--json]", 2);
      const todos = await listaDeHilos();
      const coincidencias = todos.filter(h => plano(h.title).includes(aguja));
      const hilos = op.limite ? coincidencias.slice(0, op.limite) : coincidencias;
      if (op.json) return imprimirJson(hilos);
      for (const h of hilos) console.log(`${h.conversation_id} · ${enUnaLinea(h.title, 100)}`);
      if (!hilos.length) process.stderr.write("legalitas: sin resultados\n");
      return 0;
    }
    case "leer": {
      if (pos.length !== 1 || !UUID.test(pos[0])) throw new Fallo("uso: legalitas leer <id> (un UUID; los ves con legalitas lista)", 2);
      const lista = mensajes(await leerHilo(uid(pos[0])));
      if (op.json) return imprimirJson(lista);
      mostrarMensajes(lista, op.max);
      if (!lista.length) process.stderr.write("legalitas: el hilo no tiene mensajes\n");
      return 0;
    }
    case "preguntar": {
      const [destino, ...resto] = pos;
      const texto = resto.join(" ");
      const idEnvio = op.id ?? randomUUID();
      return conCerrojo(async () => {
        let hilo = destino;
        let idPregunta = idEnvio;
        if (destino === "nueva") {
          hilo = await crearHilo(idEnvio);
          process.stderr.write(`legalitas: hilo nuevo ${hilo}\n`);
          idPregunta = randomUUID();
        }
        try {
          const respuestas = await enviarPregunta(hilo, texto, idPregunta);
          if (op.json) return imprimirJson({ conversation_id: hilo, messages: respuestas });
          mostrarMensajes(respuestas, op.max);
          console.log(`(hilo ${hilo})`);
          return 0;
        } catch (e) {
          if (destino === "nueva" && e instanceof Fallo && e.sinEnviar) {
            e.message = `${e.message} (hilo ya creado: ${hilo}; repite con: legalitas preguntar ${hilo} … --si)`;
          }
          throw e;
        }
      });
    }
    case "nueva": {
      const id = await conCerrojo(() => crearHilo(op.id ?? randomUUID()));
      if (op.json) return imprimirJson({ conversation_id: id });
      console.log(id);
      return 0;
    }
    default:
      throw new Fallo(`no conozco «${orden}»`, 2);
  }
}

export {
  analizarSetCookie as _analizarSetCookie,
  apuntarCookies as _apuntarCookies,
  aplicarSetCookie as _aplicarSetCookie,
  cabeceraCookie as _cabeceraCookie,
  conCerrojo as _conCerrojo,
  peticion as _peticion,
  prepararJarra as _prepararJarra,
  rotadas as _rotadas
};
