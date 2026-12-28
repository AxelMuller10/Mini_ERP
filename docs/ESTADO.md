# Estado: 0.2.0

## Funciona (verificado en simulador)

| Módulo | Alcance |
|---|---|
| Plataforma | Instalación, alta, reparación y baja de empresas |
| Acceso | Ingreso con Google, sesiones, roles y 21 permisos por usuario |
| Auditoría | Toda escritura y los intentos denegados, con consulta |
| Productos | Alta, edición, categorías, presentaciones y conversiones, importación con revisión |
| Stock | Recuento inicial y posteriores, ajustes, mermas, movimientos, verificación contra movimientos |
| Ventas | Varios medios de pago, descuentos por línea y global, crédito, anulación, comprobante interno |
| Clientes | Ficha, cuenta corriente, cobros parciales, límite con aviso |
| Dinero | Movimientos y saldo por medio, gastos, retiros por socio con comparación mensual |
| Inicio | Ventas con comparación, margen, inventario a costo, deudas, gastos, retiros y alertas de stock |

## Falta

**No se considera terminada ninguna fase hasta probarla en Apps Script real** (lista en INSTALACION.md, punto 7).

- **Fase 1:** despliegue y prueba real.
- **Fase 2:** promociones por cantidad, combos, segunda unidad, precio especial por cliente, arqueo de caja, saldo inicial de caja.
- **Fase 3:** proveedores, compras, recepciones parciales, lotes, vencimientos, sugerencias de compra. *Stock mínimo, de seguridad y objetivo ya se cargan, pero solo el punto de reposición (o el mínimo, si falta) genera alertas.*
- **Fase 4:** gráficos, reportes por producto, categoría y cliente, rotación, exportación a Excel, CSV y PDF.
- **Fase 5:** respaldo y restauración automáticos, medición de rendimiento, PWA, integración fiscal.

## Pruebas ejecutadas

`npm test`: 28 de 28. `npm run test:interfaz`: recorrido completo en Chrome, a 1280 y 390 px, sin errores.

| Caso pedido | Resultado |
|---|---|
| 1 a 10, 14 a 19, 21, 23, 24 | Correcto en simulador |
| 20 aislamiento | Correcto: se intentó cada acción de empresa con un usuario de otra |
| 11, 12, 13 compras; 22 restauración; 25 sin conexión | No aplican todavía: función pendiente |

**El simulador no reproduce** cuotas, demoras, autorizaciones de Google ni dos ejecuciones realmente simultáneas. Tampoco se probaron la impresión ni el ingreso contra Google real.

## Supuestos

| Supuesto | Dónde se cambia |
|---|---|
| Descuento máximo del operador: 0 % | Configuración |
| El operador puede vender a cuenta y crear clientes, sin definir límites | Usuarios |
| La semana empieza el lunes | `Finanzas.js` |
| La sesión dura 12 horas | `Autenticacion.js` |
| Los descuentos los autoriza quien registra la venta | Pendiente: autorización de un tercero |
