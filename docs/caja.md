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

Esta entrega requiere conexión para confirmar operaciones. Si aparece **Reintentar**, conserva los datos del navegador y usa esa opción desde el mismo equipo y cuenta. Si caducó la sesión, recupérala primero. Evita crear una segunda operación o entregar dinero dos veces.

## Arqueo

Registra los egresos con su motivo como administrador. Cuenta el efectivo físico y escríbelo en **Arqueo**. Si difiere del esperado, revisa los movimientos y explica la diferencia antes de pulsar **Cerrar turno**.

El efectivo esperado suma fondo inicial, ventas y abonos en efectivo, y descuenta egresos y reembolsos en efectivo.
