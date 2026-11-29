# `cli-legalitas`

CLI no oficial y sin dependencias externas (Node.js >= 22) para interactuar con el asistente de IA de Legálitas (`areaprivada.legalitas.com/digital-lawyer`) desde la terminal o desde agentes.

> **Aviso:** proyecto personal no oficial. Solo interactúa con el chat de IA (`/digital-lawyer`), nunca contacta con abogados humanos ni guarda tu contraseña.

## Inicio rápido

```sh
# 1. Inicia sesión por HTTP (pide DNI/NIE/CIF y contraseña ocultos; guarda solo las cookies en ~/.legalitas/sesion.json con chmod 600)
legalitas login

# 2. Comprueba la sesión y consulta tus hilos
legalitas estado
legalitas lista --limite 10
legalitas buscar alquiler
legalitas leer <id> --max 800

# 3. Pregunta a la IA (pide --si; admite --simular, --id, --archivo y --json)
legalitas preguntar nueva "¿Qué plazo hay para desistir de una compra online?" --si
legalitas preguntar <id> --archivo consulta.txt --si --json
```

## Comandos

| Comando | Descripción |
|---|---|
| `legalitas login [--cookie] [--probe]` | Inicia sesión por HTTP (Auth.js + Keycloak) sin navegador y guarda cookies en `~/.legalitas/sesion.json` (`0600`). `--cookie` lee una cabecera `Cookie` por stdin (respaldo ante 2FA/WAF). `--probe` verifica el formulario sin enviar credenciales. |
| `legalitas renovar [--dias N] [--forzar]` | Renueva la sesión de 30 días usando las cookies SSO de Keycloak, sin pedir contraseña (por defecto cuando quedan <= 10 días). |
| `legalitas logout [--limpiar]` | Borra `~/.legalitas/sesion.json` (`--limpiar` borra también `estado.json`). |
| `legalitas estado [--json]` | Comprueba que la sesión sigue activa (sin mostrar títulos de hilos). |
| `legalitas lista [--limite N] [--json]` | Lista los hilos del historial (`id · título`). |
| `legalitas buscar <texto> [--limite N] [--json]` | Filtra hilos por título (sin distinguir mayúsculas ni acentos). |
| `legalitas leer <id> [--max N] [--json]` | Lee los mensajes de un hilo (`Usuario:` / `IA:`). |
| `legalitas preguntar <id\|nueva> <texto…> --si` | Envía una pregunta a la IA (`--archivo <f>`, `-` por stdin, `--id <uuid>`, `--max N`, `--json`, `--simular`). |
| `legalitas nueva --si [--id <uuid>] [--json]` | Crea un hilo vacío y devuelve su UUID (`--simular` disponible). |

También acepta alias en inglés (`signin`, `renew`, `refresh`, `signout`, `status`, `list`, `ls`, `search`, `find`, `read`, `show`, `ask`, `new`, `create`).

## Alternativa con cookie del navegador (`--cookie` o variables de entorno)

Si en algún momento Keycloak o el WAF solicitan verificación interactiva:

1. Entra en `https://areaprivada.legalitas.com/digital-lawyer` en tu navegador.
2. Abre las herramientas de desarrollo (*Red / Network*), selecciona la petición a `/digital-lawyer` y copia el valor de la cabecera de petición `Cookie`.
3. Guárdalo con `legalitas login --cookie` (o en un archivo `chmod 600` referenciado por `LEGALITAS_SESION_ARCHIVO`).

### Variables de entorno (opcionales si usas `legalitas login`)

La CLI busca la sesión en este orden:

1. `LEGALITAS_SESION` — valor de la cabecera `Cookie` (ideal en entornos aislados o con secretos enmascarados).
2. `LEGALITAS_SESION_ARCHIVO` — ruta a un archivo con la cabecera `Cookie` en texto o un `sesion.json`.
3. `~/.legalitas/sesion.json` — archivo creado por `legalitas login` (`chmod 600`).

Otras variables opcionales:
- `LEGALITAS_ESTADO_DIR`: carpeta para sesión, idempotencia y cerrojo (por defecto `~/.legalitas`).
- `LEGALITAS_ROTADAS_DIR`: carpeta opcional donde guardar cookies de sesión nuevas si el servidor las rota.
- `LEGALITAS_BASE` / `LEGALITAS_AUTH_BASE`: solo `http://127.0.0.1[:puerto]` para pruebas locales.

## Garantías de seguridad y fiabilidad

- **La contraseña nunca se guarda** ni se acepta por argumentos de CLI o variables de entorno (solo lectura oculta en TTY).
- **Redirecciones estrictas durante el login:** solo permite `https://areaprivada.legalitas.com` y `https://auth.legalitas.com`.
- **Confirmación explícita:** `preguntar` y `nueva` exigen `--si` (y soportan `--simular`).
- **Idempotencia:** cada envío usa un UUID (`--id`) registrado como `possibly_sent` antes de salir; repetirlo no duplica el envío.
- **Sin redirecciones ni reintentos automáticos en operaciones:** ante cortes de red (incluso durante el streaming del cuerpo) avisa con `delivery_unknown` (*«No se sabe si salió»*).
- **Cerrojo con propietario:** evita solapar los dos `POST` secuenciales de `preguntar` y solo libera el cerrojo si el archivo sigue perteneciendo al mismo proceso.
- **Saneado de errores:** cookies, tokens `Bearer` y contraseñas se ocultan automáticamente en `stderr`.

## Instalación

### Con Node.js (>= 22)

```sh
npm link
# o directamente:
node src/legalitas.mjs --help
```

### Con Nix

```sh
nix run github:PabloPC05/cli-legalitas -- --help
nix build github:PabloPC05/cli-legalitas#legalitas
```

## Pruebas

Todas las pruebas se ejecutan contra un servidor simulado local en `127.0.0.1` (nunca tocan la web real):

```sh
npm test
```

## Licencia

Apache-2.0.
