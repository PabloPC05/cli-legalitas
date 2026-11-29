# `cli-legalitas`

CLI no oficial y sin dependencias externas (Node.js >= 22) para interactuar con el asistente de IA de Legálitas (`areaprivada.legalitas.com/digital-lawyer`) desde la terminal o desde agentes.

> **Aviso:** proyecto personal no oficial. Solo interactúa con el chat de IA (`/digital-lawyer`), nunca contacta con abogados humanos ni almacena credenciales de inicio de sesión.

## Comandos

```sh
# Lectura (sin efectos)
legalitas estado
legalitas lista [--json]
legalitas leer <id> [--max N] [--json]

# Escritura (piden --si; aceptan --simular y --id <uuid>)
legalitas preguntar <id|nueva> "¿Qué plazo hay para desistir de una compra online?" --si
legalitas preguntar <id> --archivo pregunta.txt --si [--max 800] [--json]
legalitas preguntar nueva - --si < pregunta.txt
legalitas nueva --si [--id <uuid>]
```

También acepta alias en inglés (`status`, `list`, `ls`, `read`, `show`, `ask`, `new`, `create`).

## Configuración

La CLI no hace login automático ni guarda contraseñas: usa una sesión web ya iniciada de `areaprivada.legalitas.com` en forma de cabecera `Cookie`.

| Variable | Descripción |
|---|---|
| `LEGALITAS_SESION` | Valor de la cabecera `Cookie` para `areaprivada.legalitas.com` |
| `LEGALITAS_SESION_ARCHIVO` | Alternativa: ruta a un archivo (`chmod 600`) con la cabecera `Cookie` |
| `LEGALITAS_ESTADO_DIR` | Carpeta local para idempotencia y cerrojo (por defecto `~/.legalitas`) |
| `LEGALITAS_ROTADAS_DIR` | Carpeta opcional donde volcar cookies de sesión nuevas si el servidor las rota |
| `LEGALITAS_BASE` | Solo para pruebas locales (`http://127.0.0.1[:puerto]` o `http://localhost[:puerto]`) |

## Garantías de seguridad y fiabilidad

- **Confirmación explícita:** `preguntar` y `nueva` rechazan ejecutarse sin `--si` (y soportan `--simular`).
- **Idempotencia:** cada envío usa un UUID (`--id <uuid>`, o uno generado). Se registra en estado `possibly_sent` antes de salir; repetir el mismo UUID no reenvía a ciegas, y reutilizarlo con otros argumentos falla.
- **Sin redirecciones ni reintentos automáticos:** ante `401`, `403`, `3xx`, `HX-Redirect`, formulario de contraseña o corte de conexión durante el streaming del cuerpo, la CLI no reintenta y avisa con `delivery_unknown` (*«No se sabe si salió»*).
- **Cerrojo con propietario:** evita solapar los dos `POST` secuenciales de `preguntar` y solo libera el cerrojo si el archivo sigue perteneciendo al mismo proceso.
- **Saneado de errores:** los valores de `LEGALITAS_SESION` nunca se imprimen en `stderr`.

## Instalación

### Con Node.js (>= 22)

```sh
npm link
# o directamente:
node src/legalitas.mjs --help
```

### Con Nix

```sh
nix run . -- --help
nix build .#legalitas
```

## Pruebas

Todas las pruebas se ejecutan contra un servidor simulado local en `127.0.0.1` (nunca tocan la web real):

```sh
npm test
```

## Licencia

Apache-2.0.
