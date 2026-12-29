# Estado: 2.4.0 (RUNO)

La 0.3.0 está instalada en Google y su ingreso con una segunda cuenta funciona. **La versión 2 todavía no se probó completa en Google real:** falta la lista de INSTALACION.md, punto 7.

## Funciona (verificado en simulador y en Chrome)

| Módulo | Alcance |
|---|---|
| Plataforma | Empresas, respaldos verificados, restauración y auditoría global. Solo Super Admin |
| Acceso | Ingreso con Google, sesiones, tres roles y permisos por operador |
| Ventas | Carga e historial en una pantalla, escaneo, unidad o kg, descuentos, promociones, combos, crédito, comprobante interno, anulación |
| Importar ventas | CSV de cualquier facturador que detalle productos: columnas y formatos configurables y guardados por sistema, vista previa, alias con equivalencia, omisión de lo ya importado, solo registro, reporte, anulación del lote |
| Ingresos | Carga y registro en una pantalla, escaneo, recepción parcial, gastos adicionales, pagos o deuda, anulación |
| Pedidos | A uno o varios proveedores, por correo o WhatsApp, con introducción, productos, retiro opcional y cierre. Un dueño confirma cada envío. No cambian stock ni deuda |
| Reposición | Punto, objetivo y cantidad a pedir por producto, calculados con sus ventas. Pedidos armados por proveedor, editables |
| Proveedores | Ficha, días de reposición, productos asignados de a varios, cuenta, pagos y su anulación |
| Inventarios | Existencias, indicadores, alertas editables con prueba previa, recuento, ajustes, movimientos, lotes y vencimientos |
| Productos | Códigos de barras, etiquetas en A4 o rollo de 50 × 30 mm, importación repetible, marca "A revisar" |
| Dinero | Caja por medio, arqueos, gastos, aviso de saldo insuficiente, aportes con división libre y retiros |
| KPIs | Filtros por período, categoría y canal; comparación con el período anterior; margen con aviso de costos faltantes |
| Exportación | CSV para Excel e impresión o PDF en las listas, con los filtros y permisos vigentes |

## Falta

- Prueba en Google real, incluidos el envío de correos, la apertura de WhatsApp, la cámara, la impresión de etiquetas y el rendimiento.
- Lectura de remitos y facturas con IA: módulo posterior, sin código. Ver ARQUITECTURA.md.
- Facturación ARCA: datos y adaptador preparados, sin conexión. Ver MIGRACION_ARCA.md.
- Importar un archivo real de un facturador: se probó con ejemplos inventados de tres formatos.
- Uso sin internet: ver ARQUITECTURA.md.

## Pruebas ejecutadas

- `npm test`: 89 de 89. Los cinco puntos de la 2.1.0 están en `test/importador.test.js`:

| Punto | Resultado |
|---|---|
| 1. Migración sobre una planilla con datos | Respaldo previo verificado. 0 filas borradas; cada celda anterior queda igual y en la misma columna. Repetirla no cambia nada ni crea otro respaldo. Si el respaldo falla, no se toca nada |
| 2. Reimportar el mismo archivo | 0 ventas nuevas, con número de comprobante o sin él |
| 3. Alias y unidades | Bulto × 12, pack × 6 por código de barras y kg llegan a stock en unidad base |
| 4. Impacto y anulación | Stock, caja, cuenta corriente y auditoría con el lote; anularlo deja los saldos como antes y conserva las ventas |
| 5. Permisos | Las 8 acciones de importación y las 2 fiscales rechazan en el servidor al operador sin autorización |

- `npm run test:reposicion`: asignación de proveedores, explicación del cálculo, pedido sugerido y vista de celular. La regresión y el margen se compararon con NumPy en 24 series: coinciden.
- `npm run test:pedidos`: armado, confirmación y envío en Chrome, con correo simulado. Ningún correo ni mensaje verdadero salió todavía.
- `npm run test:importar`: importación completa en Chrome, con archivo Latin-1, corte de red a mitad y vista de celular.
- `npm run test:interfaz`: recorrido completo en Chrome a 1280 y 390 px, con cámara simulada, sin errores. Corrido con datos de demostración y con el catálogo real.
- Los códigos generados (EAN-13, UPC-A, Code 128) se dibujaron y se volvieron a leer con el mismo lector que usa la aplicación.
- Actualización desde la 0.3.0 con datos creados por esa versión: conserva todo, y repetir `instalar` no cambia nada. También se completa sola si se publica el código sin ejecutar `instalar`.

**El simulador no reproduce** cuotas, demoras, autorizaciones de Google ni dos ejecuciones realmente simultáneas.

## Limitaciones conocidas

- La reposición proyecta una recta: no reconoce temporadas ni feriados. Una semana sin stock cuenta como semana sin ventas y baja el cálculo.
- No conoce el tamaño del vehículo ni el mínimo de compra de cada proveedor.
- Pedidos por correo: 100 destinatarios por día en cuentas Gmail gratuitas, sumando todas las empresas. Salen desde la cuenta que publicó RUNO, no desde la del comercio.
- Pedidos por WhatsApp: hay que tocar enviar en cada chat, y RUNO no puede saber si se mandó. Solo reconoce teléfonos argentinos con característica, o internacionales con `+`.
- Un pedido no se convierte en ingreso: al llegar la mercadería se carga en Ingresos.
- Actualizar productos por CSV: se reconocen por nombre y marca. Si se edita el nombre en la columna original, entra como producto nuevo; para renombrar están *Nuevo nombre* y *Nueva marca*. Admite una fila por producto, y no borra valores (salvo *A revisar*) ni quita presentaciones.
- Las promociones miran cada línea y su presentación: 6 unidades sueltas no activan una promoción del pack de 6.
- Los combos no reciben otros descuentos por línea y se venden enteros.
- Un pase mal cargado se corrige con el pase contrario o un arqueo; no tiene anulación propia.
- Las comisiones de tarjeta se cargan como gasto.
- Un recuento que aumenta stock no crea lote.
- La exportación llega a 5.000 filas por lista.
- La importación acepta hasta 1.000 filas por archivo, y necesita un renglón por producto: un listado de comprobantes con solo el total no alcanza.
- Las notas de crédito y las cantidades negativas se informan como error; no se importan.
- El costo de una venta importada es el del producto al momento de importar.
- Una venta cargada a mano en RUNO y también presente en el CSV entra dos veces: RUNO no puede saber que es la misma.

## Supuestos

| Supuesto | Dónde se cambia |
|---|---|
| Colchón ante imprevistos: 95 % de confianza | Configuración |
| Antes de los 60 días se repone hasta el doble del stock mínimo | `reposicionDe_` en `Reposicion.js` |
| La regresión usa hasta 26 semanas | `SEMANAS_MAX` en `Reposicion.js` |
| Un pedido suma los productos del mismo proveedor que llegarían a su punto antes de la mitad de lo que cubre | `sugerirPedidos_` en `Reposicion.js` |
| Un pedido enviado cuenta como mercadería en camino hasta el próximo ingreso del producto, o 30 días | `enCamino_` en `Reposicion.js` |
| Descuento máximo del operador: 0 % | Configuración |
| El operador puede vender a cuenta y crear clientes, sin definir límites | Usuarios |
| El stock se cuenta agrupado, no por sabor | Crear un producto por variedad |
| Las promociones no se suman: gana la más conveniente y el descuento manual la reemplaza | `calcularVenta_` en `Ventas.js` |
| El descuento global no alcanza a promociones, combos ni precios especiales | Configuración |
| El costo del producto pasa a ser el de la última compra | Configuración |
| El operador puede vincular códigos, pero no ve ingresos ni costos | Usuarios |
| Aviso de vencimiento: 30 días | Configuración |
| Las ventas importadas llevan en stock y caja la fecha del comprobante, no la de importación | `aplicarImportacion_` en `Importador.js` |
| Los importes del CSV son finales, con IVA | Elegir la columna que lo incluya |
| Las ventas "solo registro" suman en historial y KPIs | `Importador.js` |
| El flete de los ingresos anteriores a la 2.1.0 no se pasa a Gastos | Cargarlo como gasto si hace falta |
| La semana empieza el lunes | `Finanzas.js` |
| La sesión dura 12 horas | `Autenticacion.js` |
| Los descuentos los autoriza quien registra la venta | Pendiente: autorización de un tercero |
