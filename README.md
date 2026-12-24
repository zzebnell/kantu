# Kantu

Kantu es una aplicación de caja, inventario y tienda para comercios independientes en Bolivia. El [diseño](docs/specs/2026-12-23-kantu-design.md) y el [plan del MVP](docs/plans/2026-12-23-kantu-mvp.md) describen las entregas previstas.

## Requisitos

- Rust estable con Cargo y un enlazador de C. Entorno verificado con Rust 1.100.1.
- Docker con Compose v2 para PostgreSQL 17.
- Node.js y npm. Entorno verificado con Node.js 26 y npm 12.

## Arranque local

Desde la raíz del repositorio, inicia la base local de pruebas y ejecuta el servicio con las dependencias de `Cargo.lock`.

```sh
docker compose up -d --wait postgres-test
DATABASE_URL=postgres://kantu_test:kantu_test@127.0.0.1:45432/kantu_test \
  cargo run --locked --package kantu-api
```

La base usa el volumen `postgres-test-data` de Compose. El servicio escucha en `127.0.0.1:3000` de forma predeterminada. Usa `API_ADDR` para cambiar la dirección.

```sh
curl -i http://127.0.0.1:3000/api/v1/health
```

La ruta devuelve `200` y `{"database":"ready"}` cuando `SELECT 1` se completa. Devuelve `503` y `{"database":"unavailable"}` si la comprobación falla o supera el plazo de tres segundos, que incluye la obtención de la conexión. El [contrato OpenAPI](docs/api.yaml) documenta ambas respuestas.

## Migraciones

El servicio de salud funciona con una base vacía. Las migraciones de SQLx se incorporarán en `api/migrations/` al introducir las primeras tablas.

## Pruebas

Con `postgres-test` en ejecución, instala las dependencias fijadas por `package-lock.json` y ejecuta la prueba de salud.

```sh
npm ci
npx playwright test tests/salud.spec.ts --workers=1
```

Playwright arranca el servicio en `127.0.0.1:46101`, espera a que abra el puerto y lo detiene al terminar. El caso actual usa peticiones HTTP y se ejecuta sin instalar un navegador. Usa `TEST_DATABASE_URL` para indicar otra base exclusiva de pruebas. Ejecuta `npm test` para correr la suite completa.

Para detener el entorno local y conservar el volumen de pruebas, ejecuta `docker compose down`.
