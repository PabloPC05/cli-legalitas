import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { sanear } from "../src/lib/cli.mjs";
import { _loginConCredenciales } from "../src/login.mjs";
import {
  _apuntarCookies,
  _cabeceraCookie,
  _conCerrojo,
  _peticion,
  _prepararJarra,
  _reiniciar,
  _rotadas,
  analizarHtml,
  mensajes
} from "../src/nativo.mjs";
import { crearSimulador } from "./simulador.mjs";

const CLI = fileURLToPath(new URL("../src/legalitas.mjs", import.meta.url));
const SESION_PREFIX = "__Secure-authjs.session-token";

function correrCli(args, env = {}, stdinTexto = null) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { PATH: process.env.PATH, ...env },
      stdio: [stdinTexto === null ? "ignore" : "pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", d => (stdout += d));
    p.stderr.on("data", d => (stderr += d));
    p.on("error", reject);
    p.on("close", status => resolve({ status, stdout, stderr }));
    if (stdinTexto !== null) {
      p.stdin.write(stdinTexto);
      p.stdin.end();
    }
  });
}

function respuestaConCookies(cookies) {
  return { headers: { getSetCookie: () => cookies } };
}

describe("analizador HTML y entidades jurídicas españolas", () => {
  it("decodifica entidades jurídicas españolas y tipográficas", () => {
    const html = `
      <div class="chat-message chat-message-ai" id="chat-message-1">
        <div class="chat-text-message-content">
          <p>Art&iacute;culo 1&ordm;, secci&oacute;n 3&ordf; (&sect; 4): &ldquo;c&oacute;mputo&rdquo;, &lsquo;plazo&rsquo;, &Uuml;ber, &ccedil;/&Ccedil;, &copy; 2026 &middot; 10 &deg;C &plusmn; 2 m&sup2;.</p>
        </div>
      </div>`;
    const lista = mensajes(html);
    assert.equal(lista.length, 1);
    assert.equal(
      lista[0].text,
      "Artículo 1º, sección 3ª (§ 4): “cómputo”, ‘plazo’, Über, ç/Ç, © 2026 · 10 °C ± 2 m²."
    );
  });

  it("omite <script> y <style> sin romper el resto del documento", () => {
    const html = `
      <div class="chat-message chat-message-ai" id="chat-message-2">
        <div class="chat-text-message-content">
          <script>const html = "<div class='chat-message'>oculto</div>";</script>
          <p>Texto visible</p>
          <style>.a { color: red; }</style>
        </div>
      </div>`;
    const lista = mensajes(html);
    assert.equal(lista.length, 1);
    assert.equal(lista[0].text, "Texto visible");
    assert.ok(analizarHtml("<script>var a = 1 < 2;</script><p>ok</p>").hijos.length === 2);
  });
});

describe("cookies y saneado", () => {
  it("borrar .2 no borra .0 ni .1; Max-Age prevalece sobre Expires; dominio/path ajenos y Keycloak se ignoran", () => {
    const prev = process.env.LEGALITAS_SESION;
    try {
      process.env.LEGALITAS_SESION = `${SESION_PREFIX}.0=v0; ${SESION_PREFIX}.1=v1; ${SESION_PREFIX}.2=v2`;
      _reiniciar();
      _prepararJarra();
      _apuntarCookies(respuestaConCookies([`${SESION_PREFIX}.2=; Path=/; Max-Age=0`]));
      let cab = _cabeceraCookie();
      assert.ok(cab.includes(`${SESION_PREFIX}.0=v0`), cab);
      assert.ok(cab.includes(`${SESION_PREFIX}.1=v1`), cab);
      assert.ok(!cab.includes(`${SESION_PREFIX}.2=`), cab);

      _apuntarCookies(respuestaConCookies([
        `${SESION_PREFIX}.0=nuevo0; Path=/; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
        `${SESION_PREFIX}.1=nuevo1; Path=/; Max-Age=3600`,
        `${SESION_PREFIX}.1=malo; Domain=evil.com; Path=/`,
        `${SESION_PREFIX}.1=otro; Path=/otra-ruta`,
        `KEYCLOAK_IDENTITY=kc; Domain=legalitas.com; Path=/`,
        `AUTH_SESSION_ID=as; Path=/`
      ]));
      cab = _cabeceraCookie();
      assert.ok(cab.includes(`${SESION_PREFIX}.0=nuevo0`), cab);
      assert.ok(cab.includes(`${SESION_PREFIX}.1=nuevo1`), cab);
      assert.ok(!cab.includes("malo") && !cab.includes("otro"), cab);
      assert.ok(_rotadas.every(c => !c.startsWith("KEYCLOAK_") && !c.startsWith("AUTH_SESSION_ID")));
    } finally {
      _reiniciar();
      if (prev === undefined) delete process.env.LEGALITAS_SESION;
      else process.env.LEGALITAS_SESION = prev;
    }
  });

  it("un 302 con Set-Cookie no apunta cookies en rotadas", async () => {
    const sim = await crearSimulador();
    const prevBase = process.env.LEGALITAS_BASE;
    const prevSes = process.env.LEGALITAS_SESION;
    try {
      process.env.LEGALITAS_BASE = sim.base;
      process.env.LEGALITAS_SESION = `${SESION_PREFIX}.0=invalida; ${SESION_PREFIX}.1=invalida`;
      _reiniciar();
      await assert.rejects(() => _peticion("GET", "/digital-lawyer", undefined, false), err => err.codigo === 1);
      assert.equal(_rotadas.length, 0);
    } finally {
      _reiniciar();
      await sim.cerrar();
      if (prevBase === undefined) delete process.env.LEGALITAS_BASE;
      else process.env.LEGALITAS_BASE = prevBase;
      if (prevSes === undefined) delete process.env.LEGALITAS_SESION;
      else process.env.LEGALITAS_SESION = prevSes;
    }
  });

  it("sanear oculta valores de LEGALITAS_SESION y tokens Bearer", () => {
    const prev = process.env.LEGALITAS_SESION;
    try {
      process.env.LEGALITAS_SESION = `${SESION_PREFIX}.0=secreto_muy_largo_123456`;
      const limpio = sanear(`fallo con ${process.env.LEGALITAS_SESION} y secreto_muy_largo_123456 y Bearer tok_1234567890abcdef`);
      assert.ok(!limpio.includes("secreto_muy_largo_123456"));
      assert.ok(!limpio.includes("tok_1234567890abcdef"));
    } finally {
      if (prev === undefined) delete process.env.LEGALITAS_SESION;
      else process.env.LEGALITAS_SESION = prev;
    }
  });
});

describe("cerrojo con propietario", () => {
  it("crea el cerrojo con UUID y no borra el de otro proceso", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cli-legalitas-lock-"));
    const prev = process.env.LEGALITAS_ESTADO_DIR;
    try {
      process.env.LEGALITAS_ESTADO_DIR = dir;
      const ruta = join(dir, "cerrojo");
      await _conCerrojo(async () => {
        const dueno = readFileSync(ruta, "utf8");
        assert.match(dueno, /^[0-9a-f-]{36}$/);
      });
      assert.equal(existsSync(ruta), false);

      await _conCerrojo(async () => {
        writeFileSync(ruta, "otro-dueno-uuid");
      });
      assert.equal(readFileSync(ruta, "utf8"), "otro-dueno-uuid");
    } finally {
      if (prev === undefined) delete process.env.LEGALITAS_ESTADO_DIR;
      else process.env.LEGALITAS_ESTADO_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("login, renovar y logout por HTTP", () => {
  it("login --probe, login HTTP con onboarding, estado automático, renovar SSO y logout", async () => {
    const sim = await crearSimulador({ conOnboarding: true });
    const home = mkdtempSync(join(tmpdir(), "cli-legalitas-auth-"));
    const prevBase = process.env.LEGALITAS_BASE;
    const prevDir = process.env.LEGALITAS_ESTADO_DIR;
    try {
      const env = { HOME: home, LEGALITAS_BASE: sim.base };

      // 1. --probe localiza el formulario sin iniciar sesión
      let r = await correrCli(["login", "--probe"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /formulario de usuario y contraseña localizado/);
      assert.equal(sim.estado.logins, 0);

      // 2. Login HTTP completo (incluyendo salto de /onboarding)
      process.env.LEGALITAS_BASE = sim.base;
      process.env.LEGALITAS_ESTADO_DIR = join(home, ".legalitas");
      const info = await _loginConCredenciales("00000000T", "clave-demo-123");
      assert.equal(sim.estado.logins, 1);
      assert.ok(info.caduca > Math.floor(Date.now() / 1000) + 86400 * 25);
      const sesionFile = join(home, ".legalitas", "sesion.json");
      assert.equal(statSync(sesionFile).mode & 0o777, 0o600);
      assert.ok(!readFileSync(sesionFile, "utf8").includes("clave-demo-123"), "nunca guarda la contraseña");

      // 3. estado --json lee automáticamente ~/.legalitas/sesion.json sin env
      r = await correrCli(["estado", "--json"], env);
      assert.equal(r.status, 0, r.stderr);
      const st = JSON.parse(r.stdout);
      assert.equal(st.authenticated, true);
      assert.equal(st.source, "sesion");
      assert.ok(st.days_left >= 29);

      // 4. renovar sin --forzar no renueva porque aún quedan ~30 días
      r = await correrCli(["renovar"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /no hace falta renovarla/);
      assert.equal(sim.estado.renovaciones, 0);

      // 5. renovar --forzar renueva por SSO sin contraseña
      const genAntes = sim.estado.gen;
      r = await correrCli(["renovar", "--forzar"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Sesión renovada sin contraseña/);
      assert.equal(sim.estado.renovaciones, 1);
      assert.ok(sim.estado.gen > genAntes);

      // Y estado sigue funcionando con la generación nueva
      r = await correrCli(["estado"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /sesión de Legálitas: vale/);

      // 6. logout borra sesion.json
      r = await correrCli(["logout"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(existsSync(sesionFile), false);
      r = await correrCli(["estado"], env);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /legalitas login/);
    } finally {
      await sim.cerrar();
      if (prevBase === undefined) delete process.env.LEGALITAS_BASE;
      else process.env.LEGALITAS_BASE = prevBase;
      if (prevDir === undefined) delete process.env.LEGALITAS_ESTADO_DIR;
      else process.env.LEGALITAS_ESTADO_DIR = prevDir;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("login --cookie por stdin verifica y guarda sesion.json (0600)", async () => {
    const sim = await crearSimulador();
    const home = mkdtempSync(join(tmpdir(), "cli-legalitas-cookie-"));
    const env = { HOME: home, LEGALITAS_BASE: sim.base };
    try {
      let r = await correrCli(["login", "--cookie"], env, `${sim.sesion}\n`);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Sesión verificada y guardada/);
      r = await correrCli(["estado"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /sesión de Legálitas: vale/);
    } finally {
      await sim.cerrar();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("flujo completo de la CLI contra simulador local", () => {
  it("estado, lista --limite, buscar sin acentos, leer, preguntar, nueva --json, --simular e idempotencia", async () => {
    const sim = await crearSimulador();
    const home = mkdtempSync(join(tmpdir(), "cli-legalitas-home-"));
    const archivoSesion = join(home, "sesion.cookie");
    writeFileSync(archivoSesion, sim.sesion, { mode: 0o600 });
    const env = { HOME: home, LEGALITAS_BASE: sim.base, LEGALITAS_SESION_ARCHIVO: archivoSesion };
    try {
      let r = await correrCli(["estado"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /sesión de Legálitas: vale/);

      r = await correrCli(["list", "--limite", "1", "--json"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).length, 1);

      r = await correrCli(["buscar", "retencion", "--json"], env);
      assert.equal(r.status, 0, r.stderr);
      const encontrados = JSON.parse(r.stdout);
      assert.equal(encontrados.length, 1);
      assert.match(encontrados[0].title, /Alquiler & fianza/);

      r = await correrCli(["leer", sim.hiloInicial], env);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.stdout.includes("Usuario: ¿Cuántos días tengo para reclamar?"));
      assert.ok(r.stdout.includes("IA: Tienes 20 días hábiles."));
      assert.ok(!r.stdout.includes("no debe salir"));

      // Sin --si rechaza
      r = await correrCli(["preguntar", sim.hiloInicial, "sin confirmar"], env);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /--si/);
      assert.equal(sim.estado.mensajes_enviados, 0);

      // --simular no envía
      r = await correrCli(["preguntar", sim.hiloInicial, "simulada", "--simular"], env);
      assert.equal(r.status, 0);
      assert.match(r.stdout, /\[simulado\]/);
      assert.equal(sim.estado.mensajes_enviados, 0);

      // preguntar --si --json + idempotencia con --id
      const uuid = "11111111-1111-4111-8111-111111111111";
      r = await correrCli(["preguntar", sim.hiloInicial, "¿Y si es verbal?", "--si", "--id", uuid, "--json"], env);
      assert.equal(r.status, 0, r.stderr);
      const resp = JSON.parse(r.stdout);
      assert.equal(resp.conversation_id, sim.hiloInicial);
      assert.match(resp.messages[0].text, /Respuesta simulada a: ¿Y si es verbal\?/);

      // Reintentar mismo --id no reenvía
      r = await correrCli(["preguntar", sim.hiloInicial, "¿Y si es verbal?", "--si", "--id", uuid], env);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /no se repite/);
      assert.equal(sim.estado.mensajes_enviados, 1);

      // nueva --json + preguntar en hilo recién creado
      r = await correrCli(["nueva", "--si", "--json"], env);
      assert.equal(r.status, 0, r.stderr);
      const { conversation_id: nuevo } = JSON.parse(r.stdout);
      assert.match(nuevo, /^[0-9a-f-]{36}$/);
      r = await correrCli(["preguntar", nuevo, "primera pregunta", "--si"], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Respuesta simulada a: primera pregunta/);
    } finally {
      await sim.cerrar();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("corte de red a mitad del cuerpo en preguntar devuelve código 1 y delivery_unknown", async () => {
    const sim = await crearSimulador({ cortarRespuesta: true });
    const home = mkdtempSync(join(tmpdir(), "cli-legalitas-cut-"));
    try {
      const r = await correrCli(["preguntar", sim.hiloInicial, "hola", "--si"], {
        HOME: home,
        LEGALITAS_BASE: sim.base,
        LEGALITAS_SESION: sim.sesion
      });
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /No se sabe si salió/);
    } finally {
      await sim.cerrar();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rotación de sesión con LEGALITAS_ROTADAS_DIR guarda cookies nuevas y sobrevive varias peticiones", async () => {
    const sim = await crearSimulador({ rota: true });
    const home = mkdtempSync(join(tmpdir(), "cli-legalitas-rot-"));
    const rotDir = join(home, "rotadas");
    try {
      const r = await correrCli(["preguntar", "nueva", "con rotación", "--si"], {
        HOME: home,
        LEGALITAS_BASE: sim.base,
        LEGALITAS_SESION: sim.sesion,
        LEGALITAS_ROTADAS_DIR: rotDir
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(sim.estado.revocada, false);
      assert.ok(readdirSync(rotDir).some(n => n.endsWith(".rotada")));
    } finally {
      await sim.cerrar();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("valida errores de uso: --archivo con texto posicional y --help tras --", async () => {
    const home = mkdtempSync(join(tmpdir(), "cli-legalitas-uso-"));
    const f = join(home, "q.txt");
    writeFileSync(f, "pregunta desde archivo");
    try {
      let r = await correrCli(["preguntar", "nueva", "texto extra", "--archivo", f, "--si"], { HOME: home });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /no ambos/);

      r = await correrCli(["preguntar", "nueva", "--simular", "--", "--help"], { HOME: home });
      assert.equal(r.status, 0);
      assert.match(r.stdout, /\[simulado\]/);
      assert.ok(!r.stdout.includes("Códigos de salida:"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
