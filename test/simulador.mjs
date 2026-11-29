// Servidor HTTP simulado en 127.0.0.1 para probar cli-legalitas (chat + Auth.js + Keycloak + onboarding) sin tocar la web real.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const SESION = "__Secure-authjs.session-token";
const token = n => [`${SESION}.0=GEN${n}_${"a".repeat(32)}`, `${SESION}.1=GEN${n}_${"b".repeat(16)}`];

const esc = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mensajeHtml = (m, i) => (m.rol === "user"
  ? `<div class="chat-message chat-message-user" id="${randomUUID()}"><div class="chat-text-message-content"><p>${esc(m.texto)}</p></div></div>`
  : `<div class="chat-message chat-message-ai" id="chat-message-${i}"><div class="chat-text-message-content"><script>var x = "no debe salir";</script><p>${m.texto.split("\n").map(esc).join("<br>")}</p><style>.x{}</style></div></div>`);
const formulario = id => `<form id="chat-input-form" hx-post="/digital-lawyer/message/${id}"><input type="hidden" name="conversation_id" value="${id}"><input type="hidden" name="csrf" value="tok&amp;1"><textarea name="text"></textarea><button>Enviar</button></form>`;
const cookiesDe = cab => Object.fromEntries((cab ?? "").split(/;\s*/).filter(Boolean).map(c => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));

export async function crearSimulador({
  rota = false,
  opaco = "",
  cortarRespuesta = false,
  conOnboarding = false,
  ssoValido = true,
  usuarioValido = "00000000T",
  claveValida = "clave-demo-123"
} = {}) {
  const estado = { gen: 1, revocada: false, peticiones: 0, rechazadas: 0, mensajes_enviados: 0, rotaciones: 0, logins: 0, renovaciones: 0 };
  const hilos = new Map();
  const creados = new Set();
  const nuevoHilo = (titulo, mensajes = []) => {
    const id = randomUUID();
    hilos.set(id, { titulo, mensajes });
    return id;
  };
  const hiloInicial = nuevoHilo("Despido improcedente: ¿qué plazo tengo?", [
    { rol: "user", texto: "¿Cuántos días tengo para reclamar?" },
    { rol: "ia", texto: "Tienes 20 días hábiles.\nConsulta tu convenio." }
  ]);
  nuevoHilo("Alquiler & fianza: retención indebida", [{ rol: "user", texto: "Me retienen la fianza" }]);

  function sesionValida(c, crudo) {
    if (opaco && crudo === opaco) {
      if (estado.revocada) return false;
      if (estado.gen !== 1) {
        estado.revocada = true;
        return false;
      }
      return true;
    }
    const a = c[`${SESION}.0`] ?? "";
    const b = c[`${SESION}.1`] ?? "";
    const m = /^GEN(\d+)_/.exec(a);
    if (!m || !b.startsWith(`GEN${m[1]}_`) || estado.revocada) return false;
    if (Number(m[1]) !== estado.gen) {
      estado.revocada = true;
      return false;
    }
    return true;
  }

  let baseUrl = "";
  const srv = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const cuerpo = [];
    req.on("data", t => cuerpo.push(t));
    req.on("end", () => {
      const datos = new URLSearchParams(Buffer.concat(cuerpo).toString());
      estado.peticiones++;
      const c = cookiesDe(req.headers.cookie);
      const responder = (codigo, texto, cab = {}) => {
        res.writeHead(codigo, { "Content-Type": "text/html; charset=utf-8", ...cab });
        res.end(texto);
      };
      const responderJson = (codigo, obj, cab = {}) => {
        res.writeHead(codigo, { "Content-Type": "application/json", ...cab });
        res.end(JSON.stringify(obj));
      };

      // --- Rutas de autenticación Auth.js + Keycloak simuladas ---
      if (req.method === "GET" && url.pathname === "/api/auth/csrf") {
        return responderJson(200, { csrfToken: "csrf-demo-token" }, {
          "Set-Cookie": ["__Host-authjs.csrf-token=csrf-demo-token; Path=/; HttpOnly"]
        });
      }
      if (req.method === "POST" && url.pathname === "/api/auth/signin/keycloak") {
        if (datos.get("csrfToken") !== "csrf-demo-token") return responder(400, "bad csrf");
        return responderJson(200, { url: `${baseUrl}/realms/legalitas/auth` });
      }
      if (req.method === "GET" && url.pathname === "/realms/legalitas/auth") {
        if (ssoValido && c.KEYCLOAK_IDENTITY === "kc-sso-ok") {
          estado.renovaciones++;
          return responder(302, "", { Location: `${baseUrl}/api/auth/callback/keycloak?code=sso-ok` });
        }
        return responder(
          200,
          `<html><body><form action="${baseUrl}/realms/legalitas/login-actions" method="post"><input type="hidden" name="session_code" value="sc1"><input name="username"><input type="password" name="password"><button>Entrar</button></form></body></html>`
        );
      }
      if (req.method === "POST" && url.pathname === "/realms/legalitas/login-actions") {
        if (datos.get("session_code") !== "sc1" || datos.get("username") !== usuarioValido || datos.get("password") !== claveValida) {
          return responder(200, `<html><body><p>Credenciales incorrectas</p><form action="${baseUrl}/realms/legalitas/login-actions"><input name="username"><input type="password" name="password"></form></body></html>`);
        }
        estado.logins++;
        return responder(302, "", {
          Location: `${baseUrl}/api/auth/callback/keycloak?code=login-ok`,
          "Set-Cookie": ["KEYCLOAK_IDENTITY=kc-sso-ok; Path=/; HttpOnly; Max-Age=15552000"]
        });
      }
      if (req.method === "GET" && url.pathname === "/api/auth/callback/keycloak") {
        estado.gen++;
        const destino = conOnboarding && c.onboardingComplete !== "true" ? `${baseUrl}/onboarding` : `${baseUrl}/digital-lawyer`;
        return responder(302, "", {
          Location: destino,
          "Set-Cookie": token(estado.gen).map(x => `${x}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`)
        });
      }
      if (req.method === "GET" && url.pathname === "/onboarding") {
        return responder(
          200,
          `<html><body><a href="/digital-lawyer" onclick="handleOnboardingClick()">Omitir</a><script>function handleOnboardingClick(){ document.cookie = 'onboardingComplete=true; path=/; max-age=31536000; SameSite=Lax'; }</script></body></html>`
        );
      }

      // --- Rutas autenticadas del chat ---
      if (!sesionValida(c, req.headers.cookie)) {
        estado.rechazadas++;
        return responder(302, "", {
          Location: `${baseUrl}/api/auth/login`,
          "Set-Cookie": [`${SESION}.0=; Path=/; Max-Age=0`]
        });
      }
      const cab = {};
      if (rota) {
        estado.gen++;
        estado.rotaciones++;
        cab["Set-Cookie"] = [
          ...token(estado.gen).map(x => `${x}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000`),
          `incap_ses_1_2=fw${estado.gen}; Path=/; Domain=legalitas.com; Secure`
        ];
      }
      if (req.method === "GET" && url.pathname === "/digital-lawyer") {
        const items = [...hilos]
          .filter(([id]) => !creados.has(id))
          .map(([id, h]) => `<a class="digital-lawyer-item" hx-get="/htmx/digital-lawyer/chat/${id}"><span>${esc(h.titulo)}</span></a>`)
          .join("");
        return responder(200, `<html><body><div id="digital-lawyer-list">${items}</div><textarea id="chat-input"></textarea></body></html>`, cab);
      }
      let m;
      if (req.method === "GET" && (m = /^\/htmx\/digital-lawyer\/chat\/([0-9a-f-]{36})$/.exec(url.pathname)) && hilos.has(m[1])) {
        const h = hilos.get(m[1]);
        return responder(200, `<div id="chat-messages">${h.mensajes.map(mensajeHtml).join("")}</div>${formulario(m[1])}`, cab);
      }
      if (req.method === "GET" && url.pathname === "/htmx/digital-lawyer/chat/new") {
        const id = nuevoHilo("(nuevo)");
        creados.add(id);
        return responder(200, `${formulario(id)}<script>const conversationId = "${id}";</script>`, cab);
      }
      if (req.method === "POST" && url.pathname === "/chat/chat-message") {
        if (req.headers.origin === undefined || !datos.get("text")) return responder(400, "malo", cab);
        return responder(200, "<div></div>", cab);
      }
      if (req.method === "POST" && (m = /^\/digital-lawyer\/message\/([0-9a-f-]{36})$/.exec(url.pathname)) && hilos.has(m[1])) {
        if (!datos.get("text") || datos.get("csrf") !== "tok&1") return responder(400, "malo", cab);
        if (cortarRespuesta) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": "4096" });
          res.write('<div class="chat-message" id="chat-message-1"><div class="chat-text-message-content">Parcial');
          setTimeout(() => req.socket.destroy(), 20);
          return;
        }
        const h = hilos.get(m[1]);
        creados.delete(m[1]);
        if (h.titulo === "(nuevo)") h.titulo = datos.get("text").slice(0, 40);
        h.mensajes.push({ rol: "user", texto: datos.get("text") }, { rol: "ia", texto: `Respuesta simulada a: ${datos.get("text")}` });
        estado.mensajes_enviados++;
        return responder(200, h.mensajes.slice(-2).map((x, i) => mensajeHtml(x, h.mensajes.length - 2 + i)).join(""), cab);
      }
      return responder(404, "no existe", cab);
    });
  });

  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  baseUrl = `http://127.0.0.1:${port}`;
  return {
    base: baseUrl,
    sesion: opaco || token(1).join("; "),
    hiloInicial,
    estado,
    cerrar: () => new Promise(resolve => srv.close(resolve))
  };
}
