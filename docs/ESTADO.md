# Estado: 0.3.0

## Funciona (verificado en simulador)

| Módulo | Alcance |
|---|---|
| Plataforma | Instalación, alta, reparación y baja de empresas |
| Acceso | Ingreso con Google, sesiones, roles y 23 permisos por usuario |
| Auditoría | Toda escritura y los intentos denegados, con consulta |
| Productos | Alta, edición, categorías, presentaciones y conversiones, importación con revisión |
| Stock | Recuento inicial y posteriores, ajustes, mermas, movimientos, verificación contra movimientos |
| Ventas | Varios medios de pago, descuentos por línea y global, crédito, anulación, comprobante interno |
| Promociones | Por cantidad, segunda unidad y combos, con vigencia; precio especial por cliente |
| Clientes | Ficha, cuenta corriente, cobros parciales, límite con aviso |
| Dinero | Movimientos y saldo por medio, saldo inicial, aportes, pases entre medios, arqueo con o sin ajuste, gastos, retiros por socio con comparación mensual |
| Inicio | Ventas con comparación, margen, inventario a costo, deudas, gastos, retiros y alertas de stock |

## Falta

**No se considera terminada ninguna fase hasta probarla en Apps Script real** (lista en INSTALACION.md, punto 7).

- **Fase 1:** despliegue y prueba real.
- **Fase 2:** código completo; falta la prueba en Google real.
- **Fase 3:** proveedores, compras, recepciones parciales, lotes, vencimientos, sugerencias de compra. *Stock mínimo, de seguridad y objetivo ya se cargan, pero solo el punto de reposición (o el mínimo, si falta) genera alertas.*
- **Fase 4:** gráficos, reportes por producto, categoría y cliente, rotación, exportación a Excel, CSV y PDF.
- **Fase 5:** respaldo y restauración automáticos, medición de rendimiento, PWA, integración fiscal.

## Pruebas ejecutadas

`npm test`: 38 de 38. `npm run test:interfaz`: recorrido completo en Chrome, a 1280 y 390 px, sin errores.

| Caso pedido | Resultado |
|---|---|
| 1 a 10, 14 a 19, 21, 23, 24 | Correcto en simulador |
| 20 aislamiento | Correcto: se intentó cada acción de empresa con un usuario de otra |
| 11, 12, 13 compras; 22 restauración; 25 sin conexión | No aplican todavía: función pendiente |

**El simulador no reproduce** cuotas, demoras, autorizaciones de Google ni dos ejecuciones realmente simultáneas. Tampoco se probaron la impresión ni el ingreso contra Google real.

## Limitaciones conocidas

- Las promociones miran cada línea y su presentación: 6 unidades sueltas no activan una promoción del pack de 6.
- Los combos no reciben otros descuentos por línea y se venden enteros.
- Un pase o aporte mal cargado se corrige con el movimiento contrario o un arqueo; no tiene anulación propia.
- Las comisiones de tarjeta se cargan como gasto.

## Supuestos

| Supuesto | Dónde se cambia |
|---|---|
| Descuento máximo del operador: 0 % | Configuración |
| El operador puede vender a cuenta y crear clientes, sin definir límites | Usuarios |
| El stock se cuenta agrupado, no por sabor | Crear un producto por variedad |
| Las promociones no se suman: gana la más conveniente y el descuento manual la reemplaza | `calcularVenta_` en `Ventas.js` |
| El descuento global no alcanza a promociones, combos ni precios especiales | Configuración |
| La semana empieza el lunes | `Finanzas.js` |
| La sesión dura 12 horas | `Autenticacion.js` |
| Los descuentos los autoriza quien registra la venta | Pendiente: autorización de un tercero |
