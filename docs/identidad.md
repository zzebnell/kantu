# Kantu Andina

## Panel por sucursal

Abre `/` para consultar la sucursal activa. Si aún no has iniciado sesión, Kantu te lleva a `/cuenta`. Tras entrar, elige **Abrir panel**. Si todavía no perteneces a un negocio, puedes crear uno en **Mis negocios** o aceptar una invitación en **Equipo**.

**Cambiar sucursal** abre `/negocios`. Selecciona el negocio y la sucursal y vuelve a **Panel**. La aplicación consulta la sesión en `/me` y valida la selección de la pestaña con `/businesses` y `/branches` mediante `scope.ts`. La fecha corresponde a Bolivia (`America/La_Paz`). En esta entrega el área de ventas queda vacía hasta que se integren la caja y los informes.

## Marca y lectura

`Brand.svelte` dibuja en SVG la flor de seis pétalos. Usa `<Brand />` para el acceso y `<Brand compact />` para la navegación. La flor conserva sus colores en ambos temas.

| Color | Uso |
|---|---|
| Verde profundo `#07574B` | Texto y acciones en el tema claro |
| Crema `#FFF7DF` | Fondo claro y texto del tema oscuro |
| Carmesí `#CE2147` | Flor y avisos en el tema claro |
| Oro `#E79908` | Flor |
| Verde `#078069` | Flor y acciones al pasar el puntero |

La marca y los títulos usan URW Bookman si está instalada, con Noto Serif, Georgia y la familia serif del sistema como alternativas. El proyecto no descarga ni distribuye archivos tipográficos. Antes de incluir una fuente hay que comprobar y documentar la licencia de la versión elegida. Para datos y controles se usa la sans del sistema con cifras tabulares.

## Tema y teclado

El panel y los formularios usan superficies opacas. La navegación y el control flotante del tema usan vidrio. Al abrir la aplicación por primera vez se aplica la preferencia del sistema. El botón **Modo oscuro** conserva la elección en `localStorage` bajo `kantu.theme`. Si el navegador bloquea el almacenamiento, la elección dura hasta la recarga.

Usa Tab para recorrer los controles y Enter o Espacio para cambiar el tema. El foco tiene un contorno visible en ambos temas. Las transiciones solo se activan cuando el sistema permite el movimiento.

Con los servicios de [prueba](../README.md#pruebas) activos, ejecuta `npx playwright test tests/andina.spec.ts --workers=1` para comprobar el panel a 375 y 1280 px, la persistencia del tema, el movimiento reducido, el cambio de sucursal y el cierre de sesión.
