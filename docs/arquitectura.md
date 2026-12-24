# Aislamiento por negocio

Las cuentas y sesiones son globales. Una cuenta verificada puede listar sus membresías y crear negocios. El alta genera los UUID en el servidor y guarda el negocio, su primera sucursal y el propietario en una sola transacción. La sucursal de la membresía permite iniciar el selector. La clave foránea compuesta impide vincular una sucursal de otro negocio.

Cada operación privada usa `tenancy::with_scope`. La API autentica la sesión, comprueba CSRF en escrituras y configura usuario y negocio mediante `set_config` local a la transacción. Antes de entregar la transacción al módulo valida la membresía, bloquea en modo compartido la membresía y la sucursal y fija la sucursal solicitada. El propietario accede a todas las sucursales del negocio. El módulo debe comprobar el rol para la acción y usar exclusivamente la transacción entregada. Un error revierte los cambios. El commit y el rollback liberan el contexto incluso cuando el pool reutiliza la misma conexión. El selector de la pestaña guarda los identificadores por cuenta y vuelve a consultar los permisos al cargar.

Cada tabla privada nueva requiere `business_id`, referencias compuestas que incluyan ese campo, RLS habilitada y forzada y políticas para lectura y escritura con `current_business()`. Los datos de sucursal deben validar además `kantu.branch_id`. Limitar los permisos de `kantu_runtime` a las operaciones necesarias. La consulta inicial de membresías y nombres de negocio solo ve los de `current_account()`.

## Roles de PostgreSQL

La migración 002 crea el rol de grupo `kantu_runtime` si falta. Para ello necesita CREATEROLE o que el administrador lo prepare sin LOGIN, SUPERUSER ni BYPASSRLS. El migrador conserva la propiedad de las tablas. En despliegue, usar para la API una cuenta distinta, sin privilegios administrativos ni propiedad de tablas y con `GRANT kantu_runtime TO usuario_api`. La API ejecuta `SET ROLE kantu_runtime` en cada conexión y rechaza roles efectivos con SUPERUSER o BYPASSRLS. La aplicación es responsable de establecer el contexto y de no aceptar SQL del cliente.

Las pruebas migran con la cuenta de Compose en un esquema nuevo. El pool de la API de prueba usa una conexión, comprueba que RLS está activa y verifica la limpieza del contexto tras rollback y commit. El administrador comprueba que el alta revertida desapareció.
