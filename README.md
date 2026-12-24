# Kantu

Kantu es una aplicación de caja, inventario y tienda para comercios independientes en Bolivia. El [diseño](docs/specs/2026-12-23-kantu-design.md) y el [plan del MVP](docs/plans/2026-12-23-kantu-mvp.md) describen las entregas previstas.

## Requisitos

- Rust estable con Cargo y un enlazador de C. Entorno verificado con Rust 1.100.1.
- Docker con Compose v2 para PostgreSQL 17.
- Node.js y npm. Entorno verificado con Node.js 26 y npm 12.

## Arranque local

Desde la raíz del repositorio, inicia la base local de pruebas y ejecuta el servicio con las dependencias de `Cargo.lock`.

```sh
docker compose up -d --wait postgres-test mailpit
export DATABASE_URL=postgres://kantu_test:kantu_test@127.0.0.1:45432/kantu_test
cargo run --locked --bin migrate
COOKIE_SECURE=false cargo run --locked --package kantu-api
```

La base usa el volumen `postgres-test-data` de Compose. El servicio escucha en `127.0.0.1:3000` de forma predeterminada. Usa `API_ADDR` para cambiar la dirección.

```sh
curl -i http://127.0.0.1:3000/api/v1/health
```

La ruta devuelve `200` y `{"database":"ready"}` cuando `SELECT 1` se completa. Devuelve `503` y `{"database":"unavailable"}` si la comprobación falla o supera el plazo de tres segundos, que incluye la obtención de la conexión. El [contrato OpenAPI](docs/api.yaml) documenta ambas respuestas.

## Migraciones

El servicio arranca sin migrar. Antes de desplegar una versión, ejecuta `cargo run --locked --bin migrate` con `DATABASE_URL` de destino y credenciales de migración. La migración 002 prepara el rol restringido de la API. Consulta los [permisos de migración y ejecución](docs/arquitectura.md).

## Cuenta y SMTP local

Ejecuta `npm ci` y luego `npm run dev -w web`. Abre la ruta `/cuenta` en el servidor de Vite. El proxy de desarrollo usa `API_TARGET` (por defecto `http://127.0.0.1:3000`). Entra a [Mailpit](http://127.0.0.1:48025) para copiar los códigos de verificación y recuperación. La API envía mensajes sin TLS a un relay SMTP en 127.0.0.1, puerto `SMTP_PORT` (41025). Mailpit captura los mensajes solo para pruebas. No publiques sus puertos.

Los códigos vencen en 30 minutos y solo sirve el último de cada tipo. Se admiten cinco solicitudes por correo y operación de registro, acceso o recuperación cada diez minutos. Las sesiones duran 12 horas. Usa `COOKIE_SECURE=false` solo para HTTP local. Para escrituras autenticadas, envía el valor de la cabecera `X-CSRF-Token` de `GET /api/v1/me` junto con la cookie de sesión.

## Pruebas

Con ambos servicios de Compose activos, ejecuta desde la raíz

```sh
npm ci
npx playwright install chromium --only-shell
npm test
```

Playwright arranca API y web en los puertos 46101 y 46102 de loopback. El servidor de prueba migra un esquema exclusivo por ejecución y lo elimina al recibir SIGTERM. Usa `TEST_DATABASE_URL` para indicar otra base de pruebas con nombre terminado en `_test`. Para detener los servicios y conservar el volumen ejecuta `docker compose down`.

## Caja y cobros

Consulta la [guía de caja](docs/caja.md) para abrir un turno, registrar cobros y fiados, gestionar devoluciones y hacer el arqueo.

Para actualizar una instalación de la etapa de fiados, conserva el volumen de PostgreSQL y ejecuta el comando de migración de la sección **Arranque local** antes de iniciar la nueva API. La migración 011 añade devoluciones sin modificar los comprobantes anteriores.

Para probar los cobros y las devoluciones simultáneas con dos conexiones a PostgreSQL, ejecuta desde la raíz con los servicios de Compose activos

```sh
TEST_CONCURRENCY=1 npx playwright test tests/deuda.spec.ts tests/devolucion.spec.ts --workers=1
```
