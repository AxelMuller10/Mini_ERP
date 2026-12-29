# Arquitectura

```
Navegador ── google.script.run ──► api() ─► identidad ─► empresa y permiso ─► bloqueo ─► regla de negocio
                                                                                             │
             Planilla central (empresas, usuarios, sesiones)      Planilla por empresa ◄── un solo lote atómico
```

## Decisiones

| Tema | Decisión | Motivo |
|---|---|---|
| Datos | Una planilla central y una por empresa | Separación física; se puede entregar o archivar una empresa sola |
| Ejecución | Como el dueño de la app | Si ejecutara como cada usuario, habría que compartirles las planillas y podrían saltearse los permisos |
| Identidad | OpenID Connect de Google con sesión propia de 12 h | Con cuentas Gmail, Apps Script devuelve el correo vacío |
| Escritura | API de Sheets, `batchUpdate` | Es atómica: venta, pagos, stock, cuenta corriente, auditoría e idempotencia se graban todos o ninguno |
| Lectura | `SpreadsheetApp` | No consume el cupo por minuto de la API |
| Entrada | Una única función `api()` | Un solo lugar valida identidad, empresa y permiso. Las funciones terminadas en `_` no son accesibles desde el navegador |
| Estructura de las planillas | Se completa sola en la primera solicitud después de publicar código nuevo | Un código nuevo sobre una planilla anterior dejaba la aplicación inutilizable |
| Librerías | Solo ZXing 0.21.3 para leer códigos donde el navegador no trae lector (iPhone, Windows). Se baja recién al usarla y se verifica su huella | Los gráficos y los códigos de barras se dibujan con código propio |

## Límites de Google

Verificados en la documentación oficial el 28/12/2026. Google puede cambiarlos.

| Límite | Efecto | Qué se hizo |
|---|---|---|
| [Correo vacío](https://developers.google.com/apps-script/reference/base/session) con "ejecutar como yo" fuera del dominio | No se identifica al visitante | Ingreso OIDC |
| [API de Sheets: 60 escrituras por minuto por usuario](https://developers.google.com/sheets/api/limits) | Todas las empresas comparten el cupo, porque ejecuta una sola cuenta | Una escritura por operación y reintento con espera |
| [30 ejecuciones simultáneas por usuario](https://developers.google.com/apps-script/guides/services/quotas) y 6 minutos por ejecución | Ídem: cupo compartido | Operaciones cortas |
| Bloqueo único por script | Las escrituras de todas las empresas hacen fila | Espera de hasta 20 s y luego aviso "reintentá" |
| [La cámara no llega](https://discuss.google.dev/t/camera-permission-in-web-app/333827) al marco donde Google muestra la aplicación (reportado desde febrero de 2026) | No hay lector en vivo dentro de la página | Ver "Escáner" |
| Cada lectura recorre la hoja completa | Se vuelve lento con el historial | Saldos guardados; ver evolución |

**Alcance razonable (estimación, sin medir):** pocas empresas chicas y decenas de miles de movimientos cada una. Medir tiempos reales en el primer mes.

**Evolución:** 1) archivar años cerrados en otra planilla; 2) una implementación por cliente, con su propio cupo; 3) pasar los datos a Firestore o PostgreSQL. Solo cambia `Datos.js`: las reglas no conocen Sheets.

## Escáner

| Orden | Medio | Cuándo |
|---|---|---|
| 1 | Cámara en la misma pantalla | Si el navegador informa que está permitida |
| 2 | Cámara en la página auxiliar | Si `RECURSOS_URL` está configurada |
| 3 | Foto del código, lector USB o teclado | Siempre |

La página auxiliar y RUNO se hablan con `postMessage`. RUNO acepta mensajes solo de la ventana que abrió, desde ese origen y con una clave de un solo uso; la auxiliar solo responde a `googleusercontent.com`. Lo recibido es un código, que el servidor vuelve a validar. Un código se acepta tras dos lecturas iguales seguidas.

## Roles

| | Super Admin | Dueño | Operador |
|---|---|---|---|
| Empresas, respaldos y auditoría | Sí | No | No |
| Gestión completa de su comercio | De todos | Sí | No |
| Ajustes y recuentos de inventario | Sí | Sí | No, y no se puede otorgar |
| Ventas, cobros, clientes, consultas y escaneo | Sí | Sí | Sí; el dueño puede sumar o quitar permisos |

El Super Admin no es una fila editable: es la cuenta de la propiedad `PLATAFORMA_EMAIL`. Todo se decide en `Api.js` y `Permisos.js`; la pantalla solo oculta.

## Funcionamiento sin conexión

**No está soportado.** Apps Script muestra la página dentro de un marco aislado en un dominio de Google y no permite publicar el *service worker* que una PWA necesita, así que la página no abre sin internet.

Lo que sí hay: si la conexión se corta al guardar, la operación queda en el navegador como "Sin confirmar" y se reintenta con el mismo identificador, sin duplicar. Es **una** operación pendiente, no una cola.

Para soporte completo: publicar `src/web` en un hosting estático (por ejemplo Firebase Hosting) como PWA, y sumar un `doPost` que llame a la misma `api()`. La base ya está: identificadores generados en el cliente, idempotencia y ventas que admiten stock negativo. Política prevista al sincronizar: la venta se acepta y, si el stock no alcanzó, queda negativo con alerta; si cambió el precio, pasa a revisión manual.

## Reglas de negocio

- **Precio:** siempre del maestro, leído en el servidor. Si el total que vio el vendedor ya no coincide, se rechaza y se recargan los precios. Las ventas guardan precio, descuento y costo propios.
- **Descuentos:** uno por línea (porcentaje o importe) y luego uno global, repartido en proporción al neto de cada línea con suma exacta al centavo. El tope se mide sobre lo que decide el vendedor (manual más parte del global), no sobre las promociones.
- **Promociones:** cada línea lleva un solo beneficio. Gana el más conveniente entre precio especial y promociones vigentes; un descuento manual lo reemplaza. El global no alcanza a esas líneas, salvo que se active en Configuración. Un combo reparte su descuento entre los componentes, así el margen por producto sigue siendo correcto. Si sueltos costaran menos que el combo, se cobra lo menor.
- **Mismo cálculo en pantalla y servidor:** la página recibe el código de `calcularVenta_`; no hay dos versiones que puedan diferir.
- **Arqueo:** compara por medio, sin mezclar efectivo con banco. Si hubo movimientos mientras se contaba, pide repetir. El ajuste es opcional, con motivo, y no cuenta como gasto.
- **Stock:** "disponible" es el teórico, porque no hay reservas. Vender sin stock avisa y no bloquea.
- **Crédito:** solo a clientes registrados. Superar el límite avisa y no bloquea.
- **Anulaciones:** no borran; generan los movimientos opuestos, con la fecha del día en que se anula, y se admiten una sola vez. Si la venta a cuenta ya se había cobrado, queda saldo a favor.
- **Margen:** se informa solo sobre lo vendido con costo cargado, indicando cuánto quedó afuera. No se muestra ganancia neta.
- **Códigos de barras:** uno a muchos por producto. Cada lectura suma cantidad × equivalencia de la presentación. Los internos son EAN-13 con prefijo 20, reservado para uso propio.
- **Unidad o kg:** se elige al cargar. El precio, las promociones y el stock se calculan siempre en la unidad base; el peso por pieza sale de la ficha o se indica en el momento.
- **Ingresos:** el stock sube solo por lo recibido. Flete y combustible no forman parte del costo de ningún producto: los cubre el margen. Figuran como gasto operativo vinculado al ingreso (`Gastos.refTipo = INGRESO`), sin movimiento de dinero propio, porque ya salieron con el pago del ingreso. Se anulan solo con él. Costo final = (importe − descuento) ÷ cantidad en unidad base. El costo del producto pasa a ser el último, el promedio ponderado o no cambia (Configuración).
- **Reposición:** se carga solo el stock mínimo. Por producto se ajusta una regresión lineal sobre las ventas semanales. Punto de reposición = venta esperada durante la demora + colchón. Stock objetivo = venta esperada durante la demora y lo que cubre el pedido + colchón. El colchón es lo mayor entre el stock mínimo y el margen estadístico de la predicción. Todo en días hábiles, 5 por semana; cada pedido cubre 3 demoras, con un mínimo de 15 días. Antes de los 60 días corridos del primer movimiento, el punto es el stock mínimo. La recta se guarda en caché por día y se descarta al anular o importar ventas.
- **Pedidos:** uno por proveedor. Prepararlo no envía nada; confirmar es solo del dueño y falla si el destino o el texto cambiaron desde que se mostró. El correo se marca "Enviando" antes de salir: si algo se corta en el medio, no se reenvía solo y una persona decide. WhatsApp usa un enlace `wa.me`, sin API: RUNO no puede saber si se envió, por eso se marca a mano.
- **Anular un ingreso:** revierte stock, lotes, pagos y deuda. No vuelve atrás el costo del producto. Cerrar con faltantes no ajusta dinero.
- **Vencimientos:** solo en los productos que lo activan. Sale primero lo que vence antes; si los lotes no alcanzan, el resto sale sin lote y no se frena la venta.
- **Saldo insuficiente:** un egreso que deja un medio en negativo muestra disponible contra egreso y exige confirmar; queda en auditoría. Sin el permiso, se rechaza. Anular una venta no controla saldo.
- **Aportes:** se dividen por porcentaje o importe exacto. Aportes y retiros van separados de los gastos.
- **Importación de ventas:** un comprobante es una venta y entra entera o no entra. Se reconoce por sistema + tipo + punto de venta + número, o por su contenido si no hay número. Una venta importada y anulada suelta no reaparece; anular el lote entero sí permite reimportarlo. Manda el importe del archivo, no el precio de RUNO. El producto se busca por SKU, código de barras y alias, en ese orden; un nombre igual solo se sugiere. Un número o una fecha dudosos se rechazan, no se interpretan.
- **Baja rotación:** se vendió en el período menos de la mitad de lo que queda en stock.

## Seguridad

- La empresa se resuelve desde las membresías del usuario; el identificador que envía el navegador solo elige entre las propias. El id de la planilla nunca sale del servidor.
- El Super Admin entra a todas las empresas y sus acciones quedan auditadas. Además, las planillas están en su Drive. Conviene dejarlo por escrito con cada cliente.
- La sesión se guarda en el navegador: quien use ese dispositivo desbloqueado entra. Usar **Salir** en equipos compartidos.
- Desactivar un usuario corta su acceso en el acto; si se edita la planilla central a mano, puede demorar un minuto.
- Los textos se graban como texto: Sheets no los ejecuta como fórmula.

## Módulos previstos

El esquema crece agregando hojas o columnas al final. Si la planilla ya existía, antes se respalda. Las columnas `comprobanteExternoId` a `sincError`, reservadas hasta la 2.0.1 y siempre vacías, quedaron reemplazadas por las de la 2.1.0; siguen en las planillas que ya las tenían.

**Lectura de remitos y facturas con IA (no implementada).** Punto de entrada previsto: el módulo leería la foto y armaría un borrador con la misma forma que recibe `ingresos.confirmar`; una persona lo revisa en la pantalla de Ingresos y recién ahí se guarda. Falta elegir proveedor, costo por documento y dónde guardar la clave (propiedad del script, nunca en la página).

**Facturación ARCA:** ver [MIGRACION_ARCA.md](MIGRACION_ARCA.md). El único punto a reemplazar es `src/server/fiscalAdapter.js`, que hoy no se conecta a nada.
