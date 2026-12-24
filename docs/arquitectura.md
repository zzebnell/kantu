# Aislamiento por negocio

Las cuentas y sesiones son globales. Una cuenta verificada puede listar sus membresías y crear negocios. El alta genera los UUID en el servidor y guarda el negocio, su primera sucursal y el propietario en una sola transacción. La sucursal de la membresía permite iniciar el selector. La clave foránea compuesta impide vincular una sucursal de otro negocio.

Cada operación privada usa `tenancy::with_scope`. La API autentica la sesión, comprueba CSRF en escrituras y configura usuario y negocio mediante `set_config` local a la transacción. Antes de entregar la transacción al módulo valida la membresía, bloquea en modo compartido la membresía y la sucursal y fija la sucursal solicitada. El propietario accede a todas las sucursales del negocio. El módulo debe comprobar el rol para la acción y usar exclusivamente la transacción entregada. Un error revierte los cambios. El commit y el rollback liberan el contexto incluso cuando el pool reutiliza la misma conexión. El selector de la pestaña guarda los identificadores por cuenta y vuelve a consultar los permisos al cargar.

Cada tabla privada nueva requiere `business_id`, referencias compuestas que incluyan ese campo, RLS habilitada y forzada y políticas para lectura y escritura con `current_business()`. Los datos de sucursal deben validar además `kantu.branch_id`. Limitar los permisos de `kantu_runtime` a las operaciones necesarias. La consulta inicial de membresías y nombres de negocio solo ve los de `current_account()`.

## Roles de PostgreSQL

La migración 002 crea el rol de grupo `kantu_runtime` si falta. Para ello necesita CREATEROLE o que el administrador lo prepare sin LOGIN, SUPERUSER ni BYPASSRLS. El migrador conserva la propiedad de las tablas. En despliegue, usar para la API una cuenta distinta, sin privilegios administrativos ni propiedad de tablas y con `GRANT kantu_runtime TO usuario_api`. La API ejecuta `SET ROLE kantu_runtime` en cada conexión y rechaza roles efectivos con SUPERUSER o BYPASSRLS. La aplicación es responsable de establecer el contexto y de no aceptar SQL del cliente.

Las pruebas migran con la cuenta de Compose en un esquema nuevo. El pool de la API de prueba usa una conexión, comprueba que RLS está activa y verifica la limpieza del contexto tras rollback y commit. El administrador comprueba que el alta revertida desapareció.

## Equipo y sucursales

La migración 003 mantiene una membresía por cuenta y negocio. La sucursal inicial y las de `additional_branches` determinan las filas visibles por RLS. Se bloquea primero la membresía y después se leen las sucursales para ver las revocaciones confirmadas. Los módulos usan `Scope::require` con el rol mínimo de su operación. Cajero opera caja, administrador añade gestión y reportes, propietario añade equipo, titularidad y plan. El propietario accede a todas las sucursales, incluso las nuevas.

Solo tras comprobar al propietario se activa `kantu.team_owner` dentro de la transacción. Las escrituras de equipo toman un bloqueo asesor por negocio sin espera para proteger al último propietario. Si hay contención devuelven 409. Al quitar la última sucursal se elimina la membresía y sus asignaciones.

Antes de tener acceso, la cuenta verificada acepta un código de 30 minutos con sesión y CSRF. RLS comprueba correo y resumen del código. La API bloquea la invitación, fija el negocio, copia las asignaciones y consume el código en la misma transacción. El índice único por negocio y correo permite sustituir un código al reenviar. Una cuenta ya incorporada no puede recibir otro código para el mismo negocio.
