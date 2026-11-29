// Utilidades comunes de cli-legalitas: análisis de opciones, alias en inglés, errores saneados y salida JSON.
// Sin dependencias externas. Requiere Node.js >= 22.

import { readFileSync } from "node:fs";

/** Un error con código de salida estable: 1 herramienta, 2 uso/configuración, 3 red/protocolo. */
export class Fallo extends Error {
  constructor(mensaje, codigo = 1) {
    super(mensaje);
    this.codigo = codigo;
  }
}

const secretos = new Set();

/** Registra una cadena sensible (cabecera Cookie o token) para ocultarla siempre en `stderr`. */
export function registrarSecreto(valor) {
  if (typeof valor !== "string" || valor.length < 8) return;
  secretos.add(valor);
  for (const parte of valor.split(/;\s*/)) {
    const i = parte.indexOf("=");
    const v = i >= 0 ? parte.slice(i + 1) : parte;
    if (v.length >= 12) secretos.add(v);
  }
}

/** Evita que una cookie o cabecera de sesión se escape a stderr en mensajes de error. */
export function sanear(texto) {
  let s = String(texto ?? "");
  if (process.env.LEGALITAS_SESION) registrarSecreto(process.env.LEGALITAS_SESION);
  for (const sec of secretos) {
    s = s.split(sec).join("[oculto]");
  }
  return s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [oculto]");
}

/** Quita acentos y mayúsculas para búsquedas tolerantes. */
export const plano = texto => String(texto ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Una línea: espacios seguidos y saltos pasan a uno, recortada a `max` caracteres con «…». */
export function enUnaLinea(texto, max = 160) {
  const t = String(texto ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Lee las opciones de un comando. `def` dice cuáles hay: { nombre: "bool" | "valor" | "lista" | "entero" }.
 * - `--nombre valor` o `--nombre=valor`; una "lista" se da repitiendo la opción (o con comas);
 * - los guiones de una opción valen como guion bajo;
 * - `-` suelto es un posicional (leer de stdin); `--` termina las opciones.
 */
export function analizar(tokens, def, uso = "") {
  const pos = [];
  const op = {};
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") {
      pos.push(...tokens.slice(i + 1));
      break;
    }
    if (!t.startsWith("--")) {
      pos.push(t);
      continue;
    }
    const igual = t.indexOf("=");
    const nombre = (igual === -1 ? t.slice(2) : t.slice(2, igual)).replace(/-/g, "_");
    const tipo = def[nombre];
    if (!tipo) {
      const validas = Object.keys(def).map(o => `--${o.replace(/_/g, "-")}`);
      throw new Fallo(`opción desconocida --${nombre}.${validas.length ? ` Opciones: ${validas.join(", ")}.` : ""}${uso ? ` ${uso}` : ""}`, 2);
    }
    if (tipo === "bool") {
      op[nombre] = true;
      continue;
    }
    const valor = igual === -1 ? tokens[++i] : t.slice(igual + 1);
    if (valor === undefined) throw new Fallo(`--${nombre} necesita un valor`, 2);
    if (tipo === "entero") {
      const n = Number(valor);
      if (!Number.isInteger(n) || n < 0) throw new Fallo(`--${nombre} tiene que ser un entero`, 2);
      op[nombre] = n;
    } else if (tipo === "lista") {
      op[nombre] = [...(op[nombre] ?? []), ...String(valor).split(",").map(s => s.trim()).filter(Boolean)];
    } else {
      op[nombre] = valor;
    }
  }
  return { pos, op };
}

const SINONIMOS = {
  status: ["estado"],
  list: ["lista"],
  ls: ["lista"],
  search: ["buscar"],
  find: ["buscar"],
  query: ["buscar"],
  read: ["leer"],
  show: ["leer"],
  cat: ["leer"],
  get: ["leer"],
  view: ["leer"],
  open: ["leer"],
  ask: ["preguntar"],
  new: ["nueva"],
  create: ["nueva"],
  signin: ["login"],
  entrar: ["login"],
  renew: ["renovar"],
  refresh: ["renovar"],
  salir: ["logout"],
  signout: ["logout"]
};

/** ¿Es la petición de ayuda? (`--help`, `-h`, `help`, `ayuda`) */
export const esAyuda = orden => ["--help", "-h", "help", "ayuda"].includes(orden);

const distancia = (a, b) => {
  const f = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) f[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      f[i][j] = Math.min(f[i - 1][j] + 1, f[i][j - 1] + 1, f[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return f[a.length][b.length];
};

/** Resuelve el subcomando (acepta alias en inglés y sugiere correcciones si no existe). */
export function resolverOrden(cli, dado, tabla, extras = {}) {
  const nombres = Object.keys(tabla);
  if (Object.hasOwn(tabla, dado)) return dado;
  const clave = String(dado ?? "").toLowerCase().replace(/^-+/, "");
  const alias = (extras[clave] ?? SINONIMOS[clave] ?? []).find(c => Object.hasOwn(tabla, c));
  if (alias) return alias;
  const cercano = nombres.find(n => clave.length >= 3 && (n.startsWith(clave) || clave.startsWith(n) || distancia(clave, n) <= 2));
  const todos = nombres.join(", ");
  throw new Fallo(`no existe «${dado}»${cercano ? `; ¿querías \`${cli} ${cercano}\`?` : "."} Comandos: ${todos} (${cli} --help).`, 2);
}

/** Todo lo que llega por stdin, como texto. */
export function leerStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** Un texto dado como valor: `-` es stdin; con `archivo`, el contenido de ese archivo. */
export function textoDe(valor, archivo) {
  if (archivo !== undefined) {
    try {
      return readFileSync(archivo, "utf8");
    } catch (e) {
      throw new Fallo(`no pude leer ${archivo} (${e.code ?? e.message})`, 2);
    }
  }
  return valor === "-" ? leerStdin() : valor;
}

/** Imprime JSON con sangría (para `--json` y `jq`). Devuelve 0. */
export function imprimirJson(valor) {
  process.stdout.write(`${JSON.stringify(valor, null, 2)}\n`);
  return 0;
}

/** Ejecuta `principal(argv)` con formato de error uniforme y códigos de salida estables. */
export async function ejecutarCli(nombre, principal) {
  try {
    process.exitCode = await principal(process.argv.slice(2));
  } catch (error) {
    if (error?.code === "EPIPE") return;
    process.stderr.write(`${nombre}: ${sanear(error.message ?? error)}\n`);
    process.exitCode = error instanceof Fallo ? error.codigo : 3;
  }
}

process.stdout.on("error", e => {
  if (e.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw e;
});
