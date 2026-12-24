# Kantu | Diseño del MVP para Bolivia

23 de diciembre de 2026 · Base del [plan de implementación](../plans/2026-12-23-kantu-mvp.md)

## Propósito

Una persona que vende en su local y por internet debe poder atender, cobrar y cerrar caja desde un equipo modesto, incluso si pierde conexión durante una venta presencial. Kantu apunta a emprendimientos bolivianos de distintos rubros. Quiere distinguirse por la facilidad de aprendizaje, una interfaz cuidada, rapidez en horas de alta demanda y precios accesibles en bolivianos.

El primer piloto propuesto es una repostería con mostrador, pedidos por WhatsApp y tienda propia. Permite probar productos con variantes, anticipos y pedidos pendientes. El núcleo también sirve a comercios generales. El equipo validará las hipótesis de uso observando la primera venta, la corrección de un error y el cierre con comerciantes locales.

## Identidad elegida

**Kantu Andina** combina la flor geométrica de la propuesta A con el panel híbrido elegido en la comparación de interfaces. El logotipo es conceptual. La disponibilidad comercial de la marca y el dominio sigue pendiente de verificación.

| Elemento | Referencia de la maqueta |
|---|---|
| Marca y títulos | URW Bookman con alternativa serif. Verificar licencia antes de distribuir la fuente |
| Datos y controles | Sans del sistema, cifras tabulares y etiquetas en español |
| Verde profundo y crema | #07574B y #FFF7DF para texto y fondo claro |
| Carmesí, oro y verde | #CE2147, #E79908 y #078069 para flor, énfasis y gráficos |

Mantener opacas las áreas de lectura y usar vidrio en navegación y elementos flotantes. En modo oscuro ajustar contraste conservando la flor. Diferenciar estados con texto e iconos. Respetar movimiento reducido, navegación por teclado y foco visible. Las transiciones pueden interrumpirse. El comercio usa su propia marca en la tienda pública.

## Enfoques considerados y elecciones

| Decisión | Alternativas y motivo de elección |
|---|---|
| Alcance | El producto universal completo demora la salida y un solo rubro limita la audiencia. Se eligió un núcleo modular común, con especializaciones posteriores |
| Lanzamiento | El MVP reducido excluía la tienda y el ambicioso incluía gastronomía. Se eligió la fase 1 completa más pedidos web y WhatsApp |
| Cliente | La web simple limita la operación sin red y varias aplicaciones nativas multiplican entregas. Se eligió PWA instalable con expansión progresiva |
| Tecnología | Rust permite controlar memoria y concurrencia a cambio de mayor complejidad que Go. Se evitó mantener dos lenguajes de backend. Svelte 5 y SvelteKit favorecen ligereza frente al ecosistema más amplio de React. Vue y Solid fueron alternativas |
| Datos | Una base o esquema por negocio complica las migraciones del plan gratuito. Se eligió PostgreSQL compartido con RLS y opción de bases dedicadas futura |
| Inventario | La política optimista permite sobreventa y las reservas pueden inmovilizar unidades. El comercio selecciona la política y puede ajustarla por producto |
| Tienda | Temas editables por secciones ofrecen más identidad que una plantilla fija y salen antes que un constructor libre. Pedidos integrados y WhatsApp configurables |
| Negocio | Freemium permanente con suscripciones y módulos de pago. Sin publicidad ni comisiones propias por venta. Exportación disponible en todos los planes |

## Qué incluye el primer lanzamiento

Los detalles operativos de las secciones siguientes son propuestas para revisión donde el usuario dejó abierta la mecánica.

1. **Alta y acceso.** Registro con correo verificado, recuperación de cuenta, creación de negocio y primera sucursal. El propietario invita empleados y asigna acceso por sucursal. Roles iniciales de propietario, administrador y cajero. Solo el propietario gestiona plan y titularidad. El cajero vende y opera su turno. El administrador además gestiona catálogo, inventario, compras, gastos y reportes.
2. **Catálogo.** Productos simples o con variantes, SKU único por negocio, código de barras opcional, precio en Bs, costo, foto, categoría, disponibilidad por canal y stock por sucursal. Importar con vista previa y errores por fila. Archivar conserva el historial. Clientes y proveedores se asocian a ventas y compras respectivamente.
3. **Inventario.** Registrar entradas por compra, ajustes justificados, devoluciones y traspasos entre sucursales. Cada movimiento identifica producto o variante, cantidad, origen, usuario, fecha y sucursal. El saldo se reconstruye a partir de movimientos. Los traspasos se confirman en línea en una sola transacción.
4. **Caja.** Abrir turno con fondo inicial, buscar o escanear, editar cantidades, cobrar y emitir comprobante interno imprimible. Guardar precios históricos. Admite efectivo, QR estático con verificación manual, transferencia y tarjeta registrada manualmente, pagos combinados, anticipos, fiados con cliente y abonos. Un pago pendiente conserva la deuda. Anulaciones y devoluciones generan movimientos compensatorios auditados con autorización de administrador. Registrar egresos, contar efectivo, explicar diferencias y cerrar turno. El efectivo esperado suma fondo y cobros en efectivo, menos egresos y devoluciones en efectivo.
5. **Tienda.** Subdominio por negocio, temas con logo, portada, colores, secciones reordenables y vista previa. Catálogo publicado, carrito sin registro y elección de recojo o entrega por el comercio. Configuración de zonas y tarifa fija por zona. El cliente elige efectivo contra entrega o QR manual. El servidor recalcula importes y confirma disponibilidad antes de aceptar. El pago va al comercio.
6. **Pedidos.** El comercio habilita web, WhatsApp o ambos. La propuesta para WhatsApp crea un borrador con referencia y abre un mensaje preparado. El comerciante confirma la recepción desde el panel. Abrir el enlace jamás acredita envío o cobro. Un pedido web entra directamente como pendiente. El panel avisa de pedidos nuevos y permite aceptar, preparar, marcar listo, despachar, entregar o cancelar. Una referencia privada permite consultar el estado. Cada pedido se convierte en venta una sola vez. Las cancelaciones liberan reservas y exigen conciliar anticipos.
7. **Gestión.** Reportes por fecha y sucursal de ventas netas, cobros por medio, gastos, saldos pendientes, productos más vendidos, existencias y diferencias de caja. Distinguir turnos con datos pendientes de sincronización. Exportar datos del negocio en CSV. La consola interna de Kantu administra altas, estado del servicio, planes, límites y suscripciones con auditoría y acceso separado del panel del comerciante.

## Decisiones operativas propuestas para el piloto

- **Entrega y anticipos.** Registrar cada anticipo como cobro en el turno que lo recibe. Convertir el pedido en venta al entregar, aplicar anticipos y descontar la reserva. Reportar el ingreso por venta en esa fecha sin volver a sumar el efectivo recibido antes. Exigir saldo cero salvo cuando el administrador autorice fiado para un cliente identificado. En ese caso transferir el saldo a cuentas por cobrar.
- **Sucursal de origen.** Con una sola sucursal se selecciona automáticamente. Con varias, el comprador elige antes de armar el carrito entre las que permiten recojo o atienden su zona. Una sucursal atiende todo el pedido. Si cambia, revalidar precios, stock y tarifa y solicitar confirmación antes de reservar.
- **Turnos sin red.** Permitir cerrar provisionalmente y abrir otro turno en la misma caja autorizada, con nuevo conteo y fondo inicial. Sincronizar en orden. Admitir nuevos fiados offline solo para clientes ya descargados y con permiso previo. Para aplicar abonos a deudas anteriores exigir conexión y validar el saldo en una transacción, evitando cobros simultáneos sobre el mismo saldo.

## Planes y cobros de Kantu

Propuesta comercial provisional. Validar costos de soporte, almacenamiento y adquisición antes de publicar límites o precios.

| Plan | Bs/mes | Productos | Usuarios | Sucursales |
|---|---:|---:|---:|---:|
| Gratis | 0 | 30 | 1 | 1 |
| Emprendedor | 39 | 300 | 2 | 1 |
| Profesional | 79 | Sin límite comercial | 5 | 2 |
| Empresa | 149 | Sin límite comercial | 15 | 5 |

Todos incluyen POS, inventario, tienda y operación offline. Temas premium y reportes ampliados desde Emprendedor. Propuesta inicial de cobro mensual por QR o transferencia a Kantu con conciliación manual en consola. Cancelación al final del período, aviso previo y retorno a Gratis. Si excede límites, permitir consulta, exportación y reducción de uso, bloquear nuevas altas excedidas y conservar ventas e historial. El propietario elige usuarios y sucursales activos. Nunca descartar operaciones pendientes por un cambio de plan.

## Arquitectura propuesta

- Monolito modular Rust con Axum, Tokio y SQLx. Módulos de identidad, negocios, catálogo, inventario, caja, pedidos, tienda, informes, planes y sincronización. El backend es la autoridad de permisos, precios web y transacciones. Importes enteros en centavos, cantidades decimales exactas y redondeo explícito al total de línea. Hora UTC y fecha comercial en America/La_Paz.
- Svelte 5, SvelteKit y TypeScript estricto. Renderizado en servidor de la tienda pública. Aplicación administrativa instalable con recursos versionados, IndexedDB y cola persistente. Cargar cada módulo bajo demanda. Separar datos locales por negocio, sucursal, cuenta y dispositivo.
- PostgreSQL con identificadores generables sin red, claves foráneas que preserven el negocio y RLS en tablas privadas. Contexto por transacción, rol de aplicación sin privilegios de omisión y verificación de membresía y sucursal en cada operación. La tienda expone una proyección pública del catálogo. Probar aislamiento con conexiones reutilizadas. Restringir y auditar el acceso de soporte.
- Índices derivados de consultas reales, paginación por cursor y sincronización incremental por lotes. Publicar eventos pendientes de forma transaccional. Agregar caché, réplicas o particiones cuando las mediciones lo justifiquen. Registrar latencias, retrasos de sincronización y fallos sin datos personales. Respaldos cifrados con pruebas de restauración.

## Reglas de sincronización propuestas

El primer acceso y la preparación de cada caja requieren conexión. Una caja previamente autorizada conserva catálogo, precios, turno, recibos y ventas locales durante una caída. Cada venta y su operación pendiente se guardan en la misma transacción local antes de mostrar éxito. Reiniciar la aplicación recupera la cola. Los cambios de administración, tienda pública y comprobación remota de pagos requieren red. Mostrar siempre estado de conexión y pendientes.

Al reconectar, reenviar en orden por caja con espera creciente y variación aleatoria. El servidor registra identificador único de operación y resultado junto con venta, movimientos y cobros en una transacción. Repetir una operación devuelve el resultado previo. Si cambia el contenido con el mismo identificador, aislar el conflicto. Aplicar cambios remotos desde el último cursor confirmado. Cierre offline provisional hasta conciliar. Operaciones con permisos revocados pasan a revisión del propietario sin perder el registro.

- **Optimista.** Aceptar la venta presencial, permitir saldo negativo y abrir alerta de conciliación. El sitio web solo admite existencias disponibles positivas.
- **Estricta.** Reservar cupos por caja en línea. Descontarlos de lo ofrecido en web y otras cajas. Impedir venta local sobre el cupo. Reasignar tras conciliar y devolver el saldo. Un dispositivo perdido requiere intervención auditada antes de recuperar su cupo.
- **Pedidos.** Reservar en servidor al enviar por web o confirmar desde WhatsApp, con actualización atómica de disponibilidad. Liberar al cancelar o expirar un pedido pendiente sin pago tras 30 minutos. Al completar la venta consumir la reserva una sola vez. Si una venta optimista tardía deja faltantes, avisar al responsable para reconciliar con el cliente.

## Criterios de aceptación y documentación

- Completar alta, publicación, venta presencial, pedido web y por WhatsApp, cobro, devolución y cierre con conciliación exacta. Probar dos negocios, dos sucursales y dos cajas concurrentes, con acceso indebido rechazado.
- Con 10 unidades y ventas simultáneas de 7 y 5, el modo optimista registra ambas y alerta por saldo −2. Con cupos estrictos de 7 y 3 la segunda caja bloquea 5. Simular corte tras confirmación del servidor, reinicio, reintentos y recuperación sin duplicados. Probar la última unidad en disputa entre tienda y caja.
- Objetivos iniciales por validar en Android de gama media con 10.000 variantes locales. Buscar en menos de 30 ms, actualizar carrito en 16 ms y persistir venta local en 100 ms al p95. Medir el backend simple al p95 por debajo de 100 ms, primera pantalla útil en menos de 2 s bajo red de prueba documentada y animaciones a 60 FPS en equipos compatibles. Publicar hardware, concurrencia, condiciones de red y resultados reproducibles.
- Entregar guía de instalación, mapa de módulos, decisiones técnicas, modelo de datos, contrato de API, protocolo de sincronización, matriz de permisos, migraciones, recuperación, pruebas y guías de caja y administración. Documentar límites y riesgos de cada entrega.

## Evolución y límites

Tras el MVP llegarán cocina, mesas, recetas, editor avanzado, dominios propios, QR dinámico y facturación mediante proveedor antes de evaluar integración directa con SIAT. La primera versión emite comprobantes internos. Posteriormente se contemplan farmacias, automatizaciones, API pública, aplicaciones nativas e inteligencia híbrida con cálculos verificables y modelos externos para lenguaje. Marketplace, logística y expansión internacional quedan para una etapa posterior.

El equipo puede elegir bibliotecas auxiliares, estructura interna de paquetes, proveedor de infraestructura y herramientas de pruebas según mediciones, licencias y costo. Debe documentar esas decisiones y validar recuperación, permisos y rendimiento antes del piloto.
