# Estado: 2.0.1 (RUNO)

La 0.3.0 está instalada en Google y su ingreso con una segunda cuenta funciona. **La versión 2 todavía no se probó completa en Google real:** falta la lista de INSTALACION.md, punto 7.

## Funciona (verificado en simulador y en Chrome)

| Módulo | Alcance |
|---|---|
| Plataforma | Empresas, respaldos verificados, restauración y auditoría global. Solo Super Admin |
| Acceso | Ingreso con Google, sesiones, tres roles y permisos por operador |
| Ventas | Carga e historial en una pantalla, escaneo, unidad o kg, descuentos, promociones, combos, crédito, comprobante interno, anulación |
| Ingresos | Carga y registro en una pantalla, escaneo, recepción parcial, gastos adicionales, pagos o deuda, anulación |
| Proveedores | Ficha, cuenta, pagos y su anulación |
| Inventarios | Existencias, indicadores, alertas editables con prueba previa, recuento, ajustes, movimientos, lotes y vencimientos |
| Productos | Códigos de barras, etiquetas en A4 o rollo de 50 × 30 mm, importación repetible, marca "A revisar" |
| Dinero | Caja por medio, arqueos, gastos, aviso de saldo insuficiente, aportes con división libre y retiros |
| KPIs | Filtros por período, categoría y canal; comparación con el período anterior; margen con aviso de costos faltantes |
| Exportación | CSV para Excel e impresión o PDF en las listas, con los filtros y permisos vigentes |

## Falta

- Prueba en Google real, incluidas la cámara, la impresión de etiquetas y el rendimiento.
- Sugerencias de compra. Stock de seguridad y objetivo se cargan, pero nada los usa.
- Lectura de remitos y facturas con IA: módulo posterior, sin código. Ver ARQUITECTURA.md.
- Facturación externa: columnas reservadas, sin conexión.
- Uso sin internet: ver ARQUITECTURA.md.

## Pruebas ejecutadas

- `npm test`: 56 de 56.
- `npm run test:interfaz`: recorrido completo en Chrome a 1280 y 390 px, con cámara simulada, sin errores. Corrido con datos de demostración y con el catálogo real.
- Los códigos generados (EAN-13, UPC-A, Code 128) se dibujaron y se volvieron a leer con el mismo lector que usa la aplicación.
- Actualización desde la 0.3.0 con datos creados por esa versión: conserva todo, y repetir `instalar` no cambia nada. También se completa sola si se publica el código sin ejecutar `instalar`.

**El simulador no reproduce** cuotas, demoras, autorizaciones de Google ni dos ejecuciones realmente simultáneas.

## Limitaciones conocidas

- Las promociones miran cada línea y su presentación: 6 unidades sueltas no activan una promoción del pack de 6.
- Los combos no reciben otros descuentos por línea y se venden enteros.
- Un pase mal cargado se corrige con el pase contrario o un arqueo; no tiene anulación propia.
- Las comisiones de tarjeta se cargan como gasto.
- Un recuento que aumenta stock no crea lote.
- La exportación llega a 5.000 filas por lista.

## Supuestos

| Supuesto | Dónde se cambia |
|---|---|
| Descuento máximo del operador: 0 % | Configuración |
| El operador puede vender a cuenta y crear clientes, sin definir límites | Usuarios |
| El stock se cuenta agrupado, no por sabor | Crear un producto por variedad |
| Las promociones no se suman: gana la más conveniente y el descuento manual la reemplaza | `calcularVenta_` en `Ventas.js` |
| El descuento global no alcanza a promociones, combos ni precios especiales | Configuración |
| El costo del producto pasa a ser el de la última compra | Configuración |
| El operador puede vincular códigos, pero no ve ingresos ni costos | Usuarios |
| Aviso de vencimiento: 30 días | Configuración |
| La semana empieza el lunes | `Finanzas.js` |
| La sesión dura 12 horas | `Autenticacion.js` |
| Los descuentos los autoriza quien registra la venta | Pendiente: autorización de un tercero |
