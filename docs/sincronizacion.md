# Conciliación de caja

## Operación

Prepara un equipo desde Caja tras abrir el primer turno en línea. Una caída de red cambia la caja a captura local. Espera el comprobante interno y conserva los datos del navegador. El cierre sigue siendo provisional hasta recibir confirmación del servidor.

Al volver la conexión o abrir Caja, la aplicación envía los pendientes de esa cuenta, negocio, sucursal y equipo. El contador baja cuando las confirmaciones quedan guardadas en IndexedDB. Si aparece **Reintentar sincronización**, verifica la conexión y pulsa el botón. Al vencer la sesión, ingresa de nuevo con la misma cuenta y vuelve a preparar la misma caja.

Si aparece **Operación en revisión del propietario**, detén el uso de la caja y conserva el equipo. El propietario puede consultar `GET /api/v1/sync/reviews` con su sesión y las cabeceras del negocio y sucursal. Compara la operación y el motivo con el comprobante, el turno, los movimientos y los cobros antes de decidir una corrección. No repitas la venta. La revisión conserva el comando original y bloquea sus sucesores. Esta entrega permite inspección por API y deja la resolución manual fuera del flujo automático.

## Protocolo

- Cada lote de `POST /sync` contiene hasta 50 comandos del mismo dispositivo, ordenados por secuencia creciente. Cada uno se procesa en su propia transacción con permisos vigentes. Las ventas y cierres comparten la validación y los resultados de la caja conectada. La apertura comparte el registro de turno y además guarda el identificador de operación. Solo el efectivo se confirma sin red. Los cambios de precio o de permiso pueden requerir revisión.
- La clave única por negocio y operación y el bloqueo del turno protegen los reintentos. Una respuesta perdida permite recuperar el resultado incluso con el turno cerrado. Cambiar el contenido de la operación genera 409. La caja divide el lote en orden para localizar el conflicto y confirmar el prefijo. El resto permanece en el equipo. Un fallo de red, 429 o error de servidor admite hasta cinco intentos con esperas de 0,5, 1, 2 y 4 segundos y variación de ±25 %.
- Un rechazo de negocio detiene el lote y conserva el comando para el propietario. Si se revocó la sucursal, la sesión y el token CSRF siguen siendo obligatorios. Una clave foránea compuesta permite depositar únicamente comandos del dispositivo previamente registrado para esa cuenta y sucursal. Esto no restablece el acceso a datos de la sucursal.
- La migración 013 publica invalidaciones de catálogo, clientes, stock, turnos y resultados dentro de la transacción que los modificó. Al confirmar, los disparadores diferidos actualizan el contador de 012 bajo bloqueo de fila por negocio. Un rollback revierte también el contador. `GET /changes?after=0&limit=100` entrega eventos visibles en orden creciente. Continúa con `after=next` hasta recibir una página vacía. Los huecos por sucursales ajenas son normales.
- La caja consulta desde el último cursor guardado. Ante la primera invalidación o confirmación solicita una instantánea consistente a `/bootstrap`. Esta lectura reemplaza todas las páginas hasta su propio cursor y evita descargar de nuevo el catálogo cuando no hay cambios. Se vuelven a aplicar las cantidades y el efectivo de los comandos aún pendientes sobre la instantánea. El bloqueo por equipo se comparte con la actualización manual. La transacción local incluye cursor, proyección, catálogo, eliminación del prefijo confirmado y asociación del comprobante local con el identificador de venta definitivo. Las demás pestañas reciben un aviso tras confirmar.

Las mediciones de transferencia y persistencia con 10.000 variantes en Android quedan pendientes. El historial de eventos y las revisiones se conservan sin purga automática.
