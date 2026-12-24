# Caja de Kantu

## Antes de vender

1. Comprueba el negocio y la sucursal en **Caja**. Usa el mismo perfil del navegador durante el turno.
2. Cuenta los billetes y monedas. Escribe el monto en **Fondo inicial (Bs)** y pulsa **Abrir turno**. Si la caja está vacía, escribe 0.
3. Busca el producto, agrega la variante correcta y revisa la cantidad y el total.

## Cobro y comprobante

Puedes dividir el cobro entre efectivo, QR, tarjeta y transferencia. Verifica los pagos electrónicos en el banco o terminal antes de marcarlos como recibidos. Mostrar el QR de la sucursal no confirma el ingreso.

- Si dejas un pago sin verificar, su importe seguirá pendiente en **Deudas**.
- Para vender fiado, selecciona un cliente. Un administrador debe marcar **Autorizar fiado** por el importe restante.

Pulsa **Confirmar venta**. Conserva el código completo que figura junto a **Venta** en el comprobante interno. Lo necesitarás para localizar una devolución. **Reimprimir** conserva los precios originales. El comprobante interno no es una factura fiscal.

## Abonos

En **Caja → Deudas**, verifica el cliente y la venta, pulsa **Abonar**, indica el importe y el medio de pago y revisa el saldo previsto. Pulsa **Registrar abono** después de recibir el dinero. El abono cubre primero los pagos pendientes y luego el fiado. Solo el efectivo aumenta el dinero esperado en el cajón.

## Devoluciones y anulaciones

Con un turno abierto, entra como administrador en **Caja → Devoluciones**. Busca el código completo del comprobante. Para una devolución parcial indica las cantidades recibidas. Para anular lo que queda de la venta elige la anulación. Registra el motivo y elige el medio de reembolso. Tras confirmar, revisa el descuento de deuda y el desglose por medio antes de entregar el dinero.

Kantu repone las unidades y reduce primero la deuda. Solo corresponde reembolsar el exceso sobre la deuda. Los medios electrónicos se concilian manualmente. Registrar un reembolso en Kantu no ordena una transferencia bancaria.

### Ejemplo de conciliación

Una venta de dos artículos de Bs 50 deja Bs 40 en efectivo y Bs 60 fiados. El turno comenzó con Bs 0.

| Operación | Deuda | Efectivo esperado | Unidades repuestas en total |
|---|---:|---:|---:|
| Venta | Bs 60 | Bs 40 | 0 |
| Abono de Bs 20 en efectivo | Bs 40 | Bs 60 | 0 |
| Devolución de un artículo | Bs 0 | Bs 50 | 1 |
| Anulación del artículo restante | Bs 0 | Bs 0 | 2 |

En la primera devolución se cancelan Bs 40 de deuda y se entregan Bs 10 al cliente. El historial conserva la venta y los movimientos que la corrigen.

## Si se corta la conexión

Si la caja ya está preparada, puedes cobrar sin conexión y cambiar de turno. Si aparece **Reintentar**, conserva los datos del navegador y usa esa opción desde el mismo equipo y cuenta. Si caducó la sesión, recupérala primero. Evita crear una segunda operación o entregar dinero dos veces.

## Arqueo

Registra los egresos con su motivo como administrador. Cuenta el efectivo físico y escríbelo en **Arqueo**. Si difiere del esperado, revisa los movimientos y explica la diferencia antes de pulsar **Cerrar turno**.

El efectivo esperado suma fondo inicial, ventas y abonos en efectivo, y descuenta egresos y reembolsos en efectivo.

## Preparar la caja sin conexión

Usa un equipo de confianza y una conexión segura. Para probar en localhost, inicia la API con todas las migraciones aplicadas y ejecuta desde la raíz

```sh
npm run build -w web
npm run preview -w web
```

1. Inicia sesión, selecciona el negocio y la sucursal y abre un turno en **Caja** para registrar este equipo.
2. Pulsa **Preparar sin conexión** y espera **Caja preparada**. Repite la preparación para cada sucursal que necesites en esta sesión. Puedes instalar Kantu desde el menú del navegador.
3. Usa **Actualizar copia** después de cambiar el catálogo o los clientes. La consulta muestra los datos de la última descarga, que pueden diferir del saldo actual.
4. Sin red, abre la aplicación o vuelve a cargar `/caja`. Busca por nombre, SKU, código de barras o teléfono. Para agregar artículos usa **Buscar o escanear** y pulsa Enter.

## Venta local y cierre provisional

Elige un cliente descargado para autorizar fiado si tienes ese permiso. El efectivo se suma al cajón. QR, tarjeta y transferencia quedan pendientes de verificación y siguen por cobrar. La administración, los egresos, las devoluciones y los abonos a deudas anteriores requieren conexión.

Espera el comprobante interno antes de entregar la compra. **Reimprimir** usa los precios guardados. Con turno abierto, **Comprobantes locales** permite recuperar recibos pendientes. Si falla el almacenamiento, conserva los datos del sitio, libera espacio en el equipo y vuelve a intentar después de revisar los pendientes.

Cuenta el efectivo y pulsa **Cerrar turno**. El cierre es provisional. Para continuar, indica el nuevo fondo y pulsa **Abrir turno**. Cada operación aumenta el contador de pendientes. Al recuperar la conexión se envían en orden. Consulta la [guía de conciliación](sincronizacion.md) si aparece un aviso de revisión. Evita repetir esas operaciones en otra caja.

Cerrar la sesión o entrar de nuevo invalida la preparación. La marca local vence a las 12 horas, igual que la sesión. Para recuperar pendientes, vuelve a preparar la misma sucursal con la misma cuenta y equipo. La copia permanece en IndexedDB, separada por cuenta, negocio, sucursal y dispositivo. Las actualizaciones de la aplicación solo retiran recursos antiguos de la interfaz. Protege el perfil del navegador y evita borrar sus datos.

## Cupos y faltantes

En **Inventario → Política y cupos sin conexión**, el propietario elige la política general del negocio o fija una excepción para la variante seleccionada. La excepción se conserva al modificar la política general.

- **Optimista** es la opción inicial. Si la venta deja saldo negativo, se conserva y aparece una alerta en Inventario. Consulta el comprobante y contrasta el faltante con el historial y las entregas pendientes. Se muestran las cinco ventas con faltantes más recientes de la sucursal. La alerta refleja el saldo en el momento de vender.
- **Estricto** exige cupo para vender sin red. Abre el primer turno en línea y localiza el identificador de equipo en Caja. El propietario selecciona la variante y el equipo de esa sucursal en Inventario, indica unidades y pulsa **Asignar cupo**. Prepara la caja o actualiza su copia antes de desconectarla. Sin red, el disponible de esa variante es el cupo restante. Con conexión y sin pendientes, la venta usa únicamente unidades libres, incluso en la caja que tiene el cupo.

Para devolver unidades, conecta el equipo original, espera cero pendientes y pulsa **Pausar copia**. Comprueba el aviso **Copia pausada**. En Inventario, el propietario puede **Liberar cupo** y asignar otro. Para cambiar la política, pausa las copias en todas las sucursales y libera los cupos afectados. Prepara nuevamente cada caja antes de vender sin conexión.

Al actualizar desde una versión anterior, cada equipo registrado figura por conciliar, incluso si solo vendía en línea. En el perfil y la cuenta originales, pulsa **Preparar sin conexión** o **Actualizar copia**, espera la sincronización y pausa la copia. Si falla la pausa, repite esta secuencia. Conserva los datos locales.

Solo si perdiste el equipo o su perfil, selecciona el identificador en Inventario, abre **Equipo perdido**, explica la pérdida y confirma el bloqueo. Es permanente y devuelve todos sus cupos. Queda registrado quién lo hizo, cuándo y por qué. Un equipo desconectado puede seguir emitiendo comprobantes hasta recibir el bloqueo. Revisa los envíos tardíos con la [guía de conciliación](sincronizacion.md).
