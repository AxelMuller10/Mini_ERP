/** Reglas agregadas en la versión 2: códigos, unidad/kg, ingresos, lotes, socios, saldo insuficiente, indicadores, catálogo y respaldos. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { escenario } = require('./simulador');

const SIN_SALDO = ['SALDO_INSUFICIENTE'];

function base() {
  const e = escenario();
  const p = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d)).productoId;
  e.cola = p({ nombre: 'Demo cola', precio: 1000, costo: 600, presentaciones: [{ nombre: 'Pack x6', factor: 6, precio: 5500 }] });
  e.queso = p({ nombre: 'Demo queso', unidadBase: 'kg', precio: 6550, kgPorUnidad: 4 });
  e.papa = p({ nombre: 'Demo papas', precio: 500 });
  e.prod = (id) => e.admin.ok('productos.catalogo').productos.find((x) => x.productoId === id);
  e.pack = e.prod(e.cola).presentaciones[0].presentacionId;
  e.prv = e.admin.ok('proveedores.guardar', { nombre: 'Proveedor demo' }).proveedorId;
  e.saldo = (medio = 'Efectivo') => e.admin.ok('caja.movimientos').saldos.find((s) => s.medio === medio).saldo;
  e.caja = (n) => e.admin.ok('caja.mover', { tipo: 'SALDO_INICIAL', medioId: 'efectivo', importe: n });
  e.vender = (total, items, extra = {}) => e.oper.ok('ventas.confirmar', Object.assign({
    canalId: 'mostrador', entrega: 'RETIRO', items, totalEsperado: total, pagos: [{ medioId: 'efectivo', importe: total }], avisosAceptados: ['STOCK_INSUFICIENTE']
  }, extra));
  e.auditoria = (accion) => e.g.tabla(e.ssA, 'Auditoria').filter((a) => a.accion === accion);
  return e;
}

test('códigos: varios por producto, con factor propio; no se repiten; UPC y EAN equivalen', () => {
  const e = base();
  e.oper.ok('codigos.vincular', { codigo: '7790001000019', productoId: e.cola });
  e.oper.ok('codigos.vincular', { codigo: '7790001000026', productoId: e.cola, presentacionId: e.pack });
  e.oper.ok('codigos.vincular', { codigo: 'BULTO-24', productoId: e.cola, presentacionId: e.pack, cantidad: 4 });
  assert.deepEqual(e.prod(e.cola).codigos.map((c) => [c.codigo, c.presentacionId, c.cantidad]), [['7790001000019', null, 1], ['7790001000026', e.pack, 1], ['BULTO-24', e.pack, 4]]);
  assert.equal(e.oper.falla('codigos.vincular', { codigo: '7790001000019', productoId: e.papa }).codigo, 'DUPLICADO');
  e.oper.ok('codigos.vincular', { codigo: '0036000291452', productoId: e.papa });
  assert.equal(e.oper.falla('codigos.vincular', { codigo: '036000291452', productoId: e.cola }).codigo, 'DUPLICADO');
  for (const codigo of ['', 'a b c', 'ñandú', 'x', '=1+1 ']) if (codigo !== '=1+1 ') assert.equal(e.oper.falla('codigos.vincular', { codigo, productoId: e.cola }).codigo, 'DATO_INVALIDO', codigo);
  const id = e.prod(e.cola).codigos[0].codigoId;
  assert.equal(e.oper.falla('codigos.quitar', { codigoId: id }).codigo, 'SIN_PERMISO');
  e.admin.ok('codigos.quitar', { codigoId: id });
  e.oper.ok('codigos.vincular', { codigo: '7790001000019', productoId: e.papa });
  // Alta desde el escaneo: producto y código en una sola operación; si el código está tomado no se crea nada
  e.admin.ok('productos.guardar', { nombre: 'Escaneado', unidadBase: 'unidad', codigoNuevo: '7791234567898' });
  assert.equal(e.admin.falla('productos.guardar', { nombre: 'Otro', unidadBase: 'unidad', codigoNuevo: '7791234567898' }).codigo, 'DUPLICADO');
  assert.ok(!e.admin.ok('productos.catalogo').productos.some((p) => p.nombre === 'Otro'));
});

test('códigos internos: EAN-13 válido, único y solo para los que no tienen', () => {
  const e = base();
  e.admin.ok('codigos.vincular', { codigo: '7790001000019', productoId: e.cola });
  const g = e.oper.ok('codigos.generar', { productoIds: [e.cola, e.queso, e.papa] }).generados;
  assert.deepEqual(g.map((x) => x[0]), [e.queso, e.papa]);
  g.forEach(([, c]) => {
    assert.match(c, /^20\d{11}$/);
    assert.equal(c.split('').reduce((a, d, i) => a + d * (i % 2 ? 3 : 1), 0) % 10, 0);
  });
  assert.equal(e.oper.falla('codigos.generar', { productoIds: [e.queso] }).codigo, 'DATO_INVALIDO');
});

test('venta por pieza de un producto por kg, y por kg de uno por unidad', () => {
  const e = base();
  e.admin.ok('stock.contar', { items: [{ productoId: e.queso, contado: 20 }, { productoId: e.papa, contado: 10 }] });
  // 2 hormas de 4,35 kg reales = 8,7 kg × 6550
  const v = e.vender(56985, [{ productoId: e.queso, presentacionId: 'alt', cantidad: 2, pesoUnidad: 4.35 }]);
  assert.equal(e.prod(e.queso).stock, 11.3);
  const d = e.admin.ok('ventas.detalle', { ventaId: v.ventaId }).lineas[0];
  assert.deepEqual([d.cantidad, d.presentacionNombre, d.factor, d.cantidadBase, d.precioBase], [2, 'Unidad', 4.35, 8.7, 28492.5]);
  e.vender(26200, [{ productoId: e.queso, presentacionId: 'alt', cantidad: 1 }]); // sin peso usa el de la ficha: 4 kg
  assert.equal(e.prod(e.queso).stock, 7.3);
  assert.match(e.oper.falla('ventas.confirmar', { canalId: 'mostrador', entrega: 'RETIRO', items: [{ productoId: e.papa, presentacionId: 'alt', cantidad: 1 }], totalEsperado: 1 }).mensaje, /cuántos kg/);
  // Paquete de 0,25 kg a $500: medio kilo son 2 paquetes
  e.vender(1000, [{ productoId: e.papa, presentacionId: 'alt', cantidad: 0.5, pesoUnidad: 0.25 }]);
  assert.equal(e.prod(e.papa).stock, 8);
  e.admin.ok('ventas.anular', { id: v.ventaId, motivo: 'x' });
  assert.equal(e.prod(e.queso).stock, 16);
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
});

test('un precio especial por kg vale también si se vende por pieza', () => {
  const e = base();
  const cli = e.admin.ok('clientes.guardar', { nombre: 'C' }).clienteId;
  e.admin.ok('precios.guardar', { clienteId: cli, productoId: e.queso, precio: 6000 });
  e.vender(24000, [{ productoId: e.queso, presentacionId: 'alt', cantidad: 1 }], { clienteId: cli });
});

test('11. ingreso completo: normaliza unidades, suma stock, descuenta caja y actualiza costo', () => {
  const e = base();
  e.caja(100000);
  const op = crypto.randomUUID();
  const d = {
    proveedorId: e.prv, comprobante: 'R-0001', items: [{ productoId: e.cola, presentacionId: e.pack, cantidad: 10, costoUnitario: 3000 }, { productoId: e.queso, cantidad: 5.5, costoUnitario: 4000 }],
    adicionales: [{ concepto: 'Flete', importe: 5200 }], pagos: [{ medioId: 'efectivo', importe: 57200 }]
  };
  const r = e.admin.ok('ingresos.confirmar', d, op);
  assert.deepEqual(e.admin.ok('ingresos.confirmar', d, op), r);
  assert.equal(r.total, 57200);
  assert.equal(e.prod(e.cola).stock, 60);
  assert.equal(e.prod(e.queso).stock, 5.5);
  assert.equal(e.saldo(), 42800);
  // El flete se paga y queda en el ingreso, pero no entra en el costo: 3000 / 6 y 4000
  assert.equal(e.prod(e.cola).costo, 500);
  assert.equal(e.prod(e.queso).costo, 4000);
  assert.equal(e.g.tabla(e.ssA, 'Ingresos')[0].adicionales, 5200);
  assert.equal(e.g.tabla(e.ssA, 'Ingresos').length, 1);
  assert.equal(e.admin.ok('inicio.resumen').gastosMes, 5200, 'solo el flete es gasto operativo; la mercadería no');
  assert.equal(e.g.tabla(e.ssA, 'MovDinero').filter((m) => m.refTipo === 'GASTO').length, 0, 'el flete no sale dos veces de la caja');
  const flete = e.admin.ok('gastos.listar').filas[0];
  assert.deepEqual([flete.concepto, flete.categoria, flete.importe, flete.fecha], ['Flete · Ingreso 1', 'Fletes y gastos de compra', 5200, e.g.tabla(e.ssA, 'Ingresos')[0].fecha]);
  assert.match(e.admin.falla('gastos.anular', { id: flete.gastoId, motivo: 'x' }).mensaje, /junto con el ingreso/);
  assert.equal(e.oper.falla('ingresos.confirmar', d).codigo, 'SIN_PERMISO');
  e.admin.ok('ingresos.anular', { id: r.ingresoId, motivo: 'Error' });
  assert.equal(e.prod(e.cola).stock, 0);
  assert.equal(e.saldo(), 100000);
  assert.equal(e.admin.ok('inicio.resumen').gastosMes, 0, 'el flete se anula con el ingreso');
  assert.equal(e.admin.falla('ingresos.anular', { id: r.ingresoId, motivo: 'Error' }).codigo, 'YA_ANULADO');
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
});

test('12 y 13. recepción parcial: el stock sube solo por lo recibido; el resto se recibe o se cancela', () => {
  const e = base();
  const r = e.admin.ok('ingresos.confirmar', { proveedorId: e.prv, items: [{ productoId: e.cola, presentacionId: e.pack, cantidad: 10, recibida: 4, costoUnitario: 3000 }, { productoId: e.papa, cantidad: 20, recibida: 0, costoUnitario: 100 }], pagos: [] });
  assert.equal(r.recepcionCompleta, false);
  assert.equal(e.prod(e.cola).stock, 24);
  assert.equal(e.prod(e.papa).stock, 0);
  assert.equal(e.prod(e.papa).costo, null, 'sin recibir no cambia el costo');
  const det = () => e.admin.ok('ingresos.detalle', { ingresoId: r.ingresoId });
  const [l1, l2] = det().lineas;
  assert.deepEqual([l1.faltaBase, l2.faltaBase], [36, 20]);
  assert.match(e.admin.falla('ingresos.recibir', { ingresoId: r.ingresoId, items: [{ detalleId: l1.detalleId, cantidadBase: 37 }] }).mensaje, /faltan recibir 36/);
  e.admin.ok('ingresos.recibir', { ingresoId: r.ingresoId, items: [{ detalleId: l1.detalleId, cantidadBase: 36 }, { detalleId: l2.detalleId, cantidadBase: 5 }] });
  assert.equal(e.prod(e.cola).stock, 60);
  assert.equal(det().ingreso.recepcion, 'PARCIAL');
  assert.equal(e.admin.ok('ingresos.recibir', { ingresoId: r.ingresoId, cancelarResto: true }).recepcion, 'CERRADA');
  assert.equal(det().lineas[1].canceladaBase, 15);
  assert.equal(det().recepciones.length, 3);
  // Quedó todo a deuda: 32000
  assert.equal(e.admin.ok('proveedores.listar')[0].saldo, 32000);
  e.caja(50000);
  const p = e.admin.ok('proveedores.pagar', { proveedorId: e.prv, pagos: [{ medioId: 'efectivo', importe: 12000 }] });
  assert.equal(p.saldo, 20000);
  assert.equal(e.saldo(), 38000);
  e.admin.ok('proveedores.anularPago', { id: p.pagoId, motivo: 'x' });
  assert.equal(e.admin.falla('proveedores.anularPago', { id: p.pagoId, motivo: 'x' }).codigo, 'YA_ANULADO');
  assert.equal(e.admin.ok('proveedores.cuenta', { proveedorId: e.prv }).proveedor.saldo, 32000);
  e.admin.ok('ingresos.anular', { id: r.ingresoId, motivo: 'x' });
  assert.equal(e.admin.ok('proveedores.listar')[0].saldo, 0);
  assert.equal(e.prod(e.cola).stock, 0);
});

test('ingreso: descuento, costo promedio, sin costo y validaciones', () => {
  const e = base();
  const ing = (o, extra) => Object.assign({ proveedorId: e.prv, items: [Object.assign({ productoId: e.cola, cantidad: 10, costoUnitario: 800 }, o)], pagos: [] }, extra);
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 10 }] });
  e.admin.ok('config.guardar', { compras: { actualizarCosto: 'PROMEDIO' } });
  e.admin.ok('ingresos.confirmar', ing({}, { descuento: 1000 })); // 7000/10 = 700; promedio con 600 = 650
  assert.equal(e.prod(e.cola).costo, 650);
  e.admin.ok('ingresos.confirmar', ing({ costoUnitario: null }));
  assert.equal(e.prod(e.cola).costo, 650, 'un ingreso sin costo no lo pisa');
  assert.match(e.admin.falla('ingresos.confirmar', ing({}, { proveedorId: null })).mensaje, /proveedor registrado/);
  assert.match(e.admin.falla('ingresos.confirmar', ing({ recibida: 11 })).mensaje, /más de lo comprado/);
  assert.match(e.admin.falla('ingresos.confirmar', ing({}, { pagos: [{ medioId: 'efectivo', importe: 9000 }] })).mensaje, /superan/);
  for (const cantidad of [0, -1, '3', null]) assert.equal(e.admin.falla('ingresos.confirmar', ing({ cantidad })).codigo, 'DATO_INVALIDO');
});

test('lotes: exige vencimiento, sale primero lo que vence antes y la anulación lo devuelve', () => {
  const e = base();
  const p = e.prod(e.queso);
  e.admin.ok('productos.guardar', Object.assign({}, p, { controlaVencimiento: true }));
  const ing = (cantidad, lote, vencimiento) => ({ proveedorId: e.prv, items: [{ productoId: e.queso, cantidad, costoUnitario: 1, lote, vencimiento }], pagos: [] });
  assert.match(e.admin.falla('ingresos.confirmar', ing(5, 'A')).mensaje, /vencimiento/);
  e.admin.ok('ingresos.confirmar', ing(5, 'B', '2099-12-31'));
  const a = e.admin.ok('ingresos.confirmar', ing(3, 'A', '2020-01-01'));
  const lotes = () => Object.fromEntries(e.oper.ok('inventario.lotes').map((l) => [l.codigo, l.saldo]));
  assert.equal(e.oper.ok('inventario.lotes')[0].situacion, 'VENCIDO');
  const v = e.vender(26200, [{ productoId: e.queso, cantidad: 4 }]);
  assert.deepEqual(lotes(), { B: 4 });
  e.admin.ok('ventas.anular', { id: v.ventaId, motivo: 'x' });
  assert.deepEqual(lotes(), { A: 3, B: 5 });
  // Vender más que los lotes no se bloquea
  e.vender(65500, [{ productoId: e.queso, cantidad: 10 }]);
  assert.deepEqual(lotes(), {});
  assert.equal(e.prod(e.queso).stock, -2);
  e.admin.ok('ingresos.anular', { id: a.ingresoId, motivo: 'x' });
  assert.equal(e.prod(e.queso).stock, -5);
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
});

test('aportes: 100/0, 70/30, 50/50 e importes libres, con suma exacta', () => {
  const e = base();
  const ap = (importe, modo, a, b) => e.admin.ok('aportes.registrar', { importe, modo, medioId: 'efectivo', partes: [{ socioId: 'socio1', valor: a }, { socioId: 'socio2', valor: b }] });
  assert.deepEqual(ap(1000, 'PORCENTAJE', 100, 0).partes, [{ socioId: 'socio1', importe: 1000 }]);
  assert.deepEqual(ap(1000.01, 'PORCENTAJE', 70, 30).partes.map((x) => x.importe), [700.01, 300]);
  assert.deepEqual(ap(0.01, 'PORCENTAJE', 50, 50).partes.map((x) => x.importe), [0.01]);
  const g = ap(5000, 'IMPORTE', 1234.56, 3765.44);
  assert.equal(e.saldo(), 7000.02);
  const falla = (o) => e.admin.falla('aportes.registrar', Object.assign({ importe: 100, modo: 'PORCENTAJE', medioId: 'efectivo', partes: [{ socioId: 'socio1', valor: 60 }, { socioId: 'socio2', valor: 30 }] }, o));
  assert.match(falla({}).mensaje, /suman 90/);
  assert.match(falla({ modo: 'IMPORTE' }).mensaje, /Las partes suman/);
  assert.match(falla({ partes: [{ socioId: 'socio1', valor: 50 }, { socioId: 'socio1', valor: 50 }] }).mensaje, /repetido/);
  const l = e.admin.ok('aportes.listar');
  assert.deepEqual(l.socios.map((s) => s.acumulado), [2934.58, 4065.44]);
  e.admin.ok('aportes.anular', { id: g.grupoId, motivo: 'x' });
  assert.equal(e.admin.falla('aportes.anular', { id: g.grupoId, motivo: 'x' }).codigo, 'YA_ANULADO');
  assert.equal(e.saldo(), 2000.02);
  const r = e.admin.ok('inicio.resumen');
  assert.equal(r.gastosMes, 0);
  assert.ok(r.retirosMes.every((x) => x.importe === 0));
  assert.equal(e.oper.falla('aportes.listar').codigo, 'SIN_PERMISO');
});

test('saldo insuficiente: avisa con los importes, exige confirmar, audita, y sin permiso rechaza', () => {
  const e = base();
  e.caja(100);
  const casos = [
    ['gastos.registrar', { categoriaId: 'otros', concepto: 'x', importe: 150, medioId: 'efectivo' }],
    ['retiros.registrar', { socioId: 'socio1', importe: 150, medioId: 'efectivo' }],
    ['caja.mover', { tipo: 'PASE', medioId: 'efectivo', destinoId: 'transferencia', importe: 150 }],
    ['ingresos.confirmar', { proveedorId: e.prv, items: [{ productoId: e.cola, cantidad: 1, costoUnitario: 150 }], pagos: [{ medioId: 'efectivo', importe: 150 }] }],
    ['proveedores.pagar', { proveedorId: e.prv, pagos: [{ medioId: 'efectivo', importe: 100 }, { medioId: 'efectivo', importe: 50 }], avisosAceptados: ['PAGO_MAYOR'] }]
  ];
  for (const [accion, d] of casos) {
    const err = e.admin.falla(accion, d);
    assert.equal(err.codigo, 'REQUIERE_CONFIRMACION', accion);
    assert.equal(err.detalle[0].tipo, 'SALDO_INSUFICIENTE');
    assert.match(err.mensaje, /disponible \$ 100,00, egreso \$ 150,00.*-\$ 50,00/);
  }
  assert.equal(e.saldo(), 100);
  assert.equal(e.auditoria('EGRESO_SIN_SALDO').length, 0);
  e.admin.ok(casos[0][0], Object.assign({ avisosAceptados: SIN_SALDO }, casos[0][1]));
  assert.equal(e.saldo(), -50);
  const a = e.auditoria('EGRESO_SIN_SALDO');
  assert.equal(a.length, 1);
  assert.deepEqual([JSON.parse(a[0].antes), JSON.parse(a[0].despues)], [{ disponible: 100 }, { egreso: 150, saldo: -50, operacion: 'gastos.registrar' }]);
  const emp = e.admin.ok('usuarios.listar').filas.find((x) => x.email === 'emp@gmail.com');
  e.admin.ok('usuarios.guardar', { membresiaId: emp.membresiaId, nombre: 'E', rol: 'OPERADOR', permisos: ['gastos.gestionar'] });
  assert.equal(e.oper.falla(casos[0][0], Object.assign({ avisosAceptados: SIN_SALDO }, casos[0][1])).codigo, 'SALDO_INSUFICIENTE');
});

test('alertas: umbral por producto, general y negativo', () => {
  const e = base();
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 8 }, { productoId: e.papa, contado: 3 }] });
  const sit = () => [e.cola, e.papa, e.queso].map((id) => e.prod(id).situacion);
  assert.deepEqual(sit(), ['NORMAL', 'NORMAL', 'SIN_STOCK']);
  e.admin.ok('inventario.alertas', { umbralGeneral: 5, diasVencimiento: 30 });
  assert.deepEqual(sit(), ['NORMAL', 'CRITICO', 'SIN_STOCK'], 'lo que nunca se contó no dispara el umbral general');
  e.admin.ok('inventario.umbrales', { items: [{ productoId: e.cola, puntoReposicion: 10 }, { productoId: e.papa, puntoReposicion: 0 }] });
  assert.deepEqual(sit(), ['CRITICO', 'NORMAL', 'SIN_STOCK']);
  assert.equal(e.oper.falla('inventario.umbrales', { items: [] }).codigo, 'SIN_PERMISO');
});

test('indicadores: período, comparación, categoría, canal, costos faltantes y sin movimiento', () => {
  const e = base();
  e.admin.ok('productos.importar', { filas: [{ nombre: 'Agua', categoria: 'Bebidas', precio: 100 }] });
  const agua = e.admin.ok('productos.catalogo').productos.find((p) => p.nombre === 'Agua');
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 100 }, { productoId: e.papa, contado: 7 }, { productoId: agua.productoId, contado: 50 }] });
  e.vender(2000, [{ productoId: e.cola, cantidad: 2 }]);
  const v = e.vender(300, [{ productoId: agua.productoId, cantidad: 3 }], { canalId: 'whatsapp' });
  e.vender(1000, [{ productoId: e.cola, cantidad: 1 }]);
  // La última pasa al mes anterior del rango elegido
  const hoja = e.g.planillas.get(e.ssA).getSheetByName('Ventas');
  const col = hoja.datos[0].indexOf('fecha');
  const hoy = hoja.datos[1][col];
  const ayer = e.g.sandbox.sumarDias_(hoy, -1);
  hoja.datos[3][col] = ayer;
  const k = e.admin.ok('kpis.resumen', { desde: hoy, hasta: hoy });
  assert.deepEqual([k.ventas.total, k.ventas.anterior, k.ventas.cantidad], [2300, 1000, 2]);
  assert.deepEqual(k.serie, [{ desde: hoy, hasta: hoy, actual: 2300, anterior: 1000, descuentos: 0, margen: 800 }]);
  assert.deepEqual(k.margen, { estado: 'PARCIAL', margen: 800, ventasConCosto: 2000, ventasSinCosto: 300, productosSinCosto: 3 });
  assert.equal(k.top[0].producto, 'Demo cola');
  assert.equal(k.top[1].margen, null);
  assert.deepEqual(k.sinMovimiento.map((x) => x.producto), ['Demo papas']);
  assert.deepEqual(k.categorias, [{ nombre: 'Sin categoría', importe: 2000 }, { nombre: 'Bebidas', importe: 300 }]);
  assert.deepEqual(k.medios, [{ nombre: 'Efectivo', importe: 2300 }]);
  assert.equal(e.admin.ok('kpis.resumen', { desde: hoy, hasta: hoy, canalId: 'whatsapp' }).ventas.total, 300);
  const c = e.admin.ok('kpis.resumen', { desde: hoy, hasta: hoy, categoriaId: agua.categoriaId });
  assert.equal(c.ventas.total, 300);
  assert.equal(c.medios, null);
  e.admin.ok('ventas.anular', { id: v.ventaId, motivo: 'x' });
  assert.equal(e.admin.ok('kpis.resumen', { desde: hoy, hasta: hoy }).ventas.total, 2000);
  for (const [desde, n, paso] of [['2026-01-01', 31, 'DIA'], ['2026-01-01', 32, 'SEMANA'], ['2026-01-15', 300, 'MES']]) {
    const t = e.g.sandbox.tramos_(desde, e.g.sandbox.sumarDias_(desde, n - 1));
    assert.equal(t.paso, paso);
    assert.equal(t.tramos.reduce((a, x) => a + e.g.sandbox.diasEntre_(x.desde, x.hasta) + 1, 0), n, 'los tramos cubren el período sin huecos');
  }
  assert.equal(e.oper.falla('kpis.resumen').codigo, 'SIN_PERMISO');
});

test('catálogo: importar dos veces no duplica; entra sin stock, sin costo y con la nota a revisar', () => {
  const e = base();
  const filas = ['Quesos y salames', 'Comestibles', 'Bebidas', 'Limpieza'].flatMap((categoria, i) => [1, 2].map((n) => ({ nombre: 'P' + i + n, marca: 'M', categoria, precio: 10 * n, revisar: 'Validar precio' })));
  const r = e.admin.ok('productos.importar', { filas });
  assert.deepEqual([r.importados, r.omitidos, r.categorias], [8, 0, 4]);
  const p0 = e.admin.ok('productos.catalogo').productos.find((p) => p.nombre === 'P01');
  assert.deepEqual([p0.stock, p0.contado, p0.costo, p0.revisar], [0, false, null, 'Validar precio']);
  e.admin.ok('productos.guardar', Object.assign({}, p0, { precio: 99, revisar: null }));
  const r2 = e.admin.ok('productos.importar', { filas: filas.concat({ nombre: 'Nuevo', categoria: 'bebidas' }) });
  assert.deepEqual([r2.importados, r2.omitidos, r2.categorias], [1, 8, 0]);
  const r3 = e.admin.ok('productos.importar', { filas });
  assert.equal(r3.importados, 0);
  const cat = e.admin.ok('productos.catalogo');
  assert.equal(cat.productos.length, 3 + 9);
  assert.equal(cat.categorias.length, 4);
  assert.equal(cat.productos.find((p) => p.nombre === 'P01').precio, 99, 'reimportar no pisa lo corregido');
  assert.equal(e.g.tabla(e.ssA, 'MovStock').length, 0);
});

test('22. respaldo verificado y restauración; el activador no repite antes de tiempo', () => {
  const e = base();
  e.g.estado.emailActivo = 'dueno@gmail.com';
  e.g.sandbox.respaldar();
  e.g.sandbox.respaldar();
  const lista = e.plat.ok('plataforma.respaldos');
  assert.equal(lista.length, 3, 'central y dos empresas, una sola vez');
  assert.ok(lista.every((r) => r.resultado === 'OK'));
  e.g.estado.emailActivo = '';
  e.admin.ok('clientes.guardar', { nombre: 'Posterior al respaldo' });
  e.g.estado.emailActivo = 'dueno@gmail.com';
  const r = e.plat.ok('plataforma.restaurar', { respaldoId: lista.find((x) => x.empresaId === e.A).respaldoId });
  assert.equal(r.descuadres, 0);
  e.g.estado.emailActivo = '';
  assert.equal(e.admin.ok('clientes.listar').length, 0);
  assert.equal(e.admin.ok('productos.catalogo').productos.length, 3);
  assert.equal(e.g.tabla(e.ssA, 'Clientes').length, 1, 'la planilla anterior queda intacta');
  e.admin.ok('clientes.guardar', { nombre: 'Sigue funcionando' });
  // Una copia que no coincide se informa como error
  const copiar = e.g.planillas.get(e.ssB).copy;
  e.g.planillas.get(e.ssB).copy = function (n) { const c = copiar.call(this, n); c.getSheetByName('Config').datos.pop(); return c; };
  e.g.estado.emailActivo = 'dueno@gmail.com';
  assert.equal(e.plat.falla('plataforma.respaldar', { empresaId: e.B }).codigo, 'RESPALDO_FALLIDO');
  assert.equal(e.plat.ok('plataforma.respaldos')[0].resultado, 'ERROR');
});

test('exportar trae todas las filas del filtro, no solo la página', () => {
  const e = base();
  for (let i = 0; i < 55; i++) e.vender(1000, [{ productoId: e.cola, cantidad: 1 }]);
  assert.equal(e.admin.ok('ventas.listar').filas.length, 50);
  assert.equal(e.admin.ok('ventas.listar', { todo: true }).filas.length, 55);
});

test('actualizar desde la 0.3.0: dueño, código de barras y colores se migran; lo personalizado no se toca', () => {
  const e = base();
  const ss = e.g.planillas.get(e.ssA);
  const celda = (hoja, id, col, valor) => { const d = ss.getSheetByName(hoja).datos; d.find((f) => f[0] === id)[d[0].indexOf(col)] = valor; };
  ['CodigosBarras', 'Lotes', 'MovLotes', 'Proveedores', 'MovProveedores', 'Ingresos', 'IngresosDetalle', 'Recepciones', 'Aportes'].forEach((n) => ss.deleteSheet(ss.getSheetByName(n)));
  ss.getSheetByName('Config').datos = ss.getSheetByName('Config').datos.filter((f) => f[0] !== 'inventario' && f[0] !== 'compras');
  celda('Config', 'marca', 'valor', JSON.stringify({ colorPrimario: '#17494d', colorSecundario: '#b4552d', logo: '' }));
  celda('Productos', e.cola, 'codigoBarras', '0036000291452');
  celda('Esquema', 'version', 'valor', 2);
  const mem = e.g.central().getSheetByName('Membresias').datos;
  mem.forEach((f) => { if (f[4] === 'DUENO') f[4] = 'ADMINISTRADOR'; });
  e.g.limpiarCache();
  e.g.estado.emailActivo = 'dueno@gmail.com';
  assert.match(e.g.sandbox.instalar(), /códigos de barras: 1; colores de RUNO/);
  assert.match(e.g.sandbox.instalar(), /Los Miller's: sin cambios/);
  e.g.estado.emailActivo = '';
  assert.equal(e.prod(e.cola).codigos[0].codigo, '036000291452');
  assert.equal(e.admin.ok('config.leer').marca.colorPrimario, '#141b2d');
  assert.equal(e.admin.ok('usuarios.listar').filas[0].rol, 'DUENO');
  e.admin.ok('aportes.listar');
});

test('código nuevo sobre planillas de la 0.3.0, sin ejecutar instalar: la primera solicitud completa la estructura', () => {
  const e = base();
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 10 }] });
  // Como la dejó la 0.3.0: sin las columnas ni las hojas nuevas, y sin marca de versión.
  const vieja = (id, hojas, columnas) => {
    const ss = e.g.planillas.get(id);
    ss.hojas = ss.hojas.filter((h) => !hojas.includes(h.nombre));
    ss.hojas.forEach((h) => {
      const quitar = (columnas[h.nombre] || []).map((c) => h.datos[0].indexOf(c));
      h.datos = h.datos.map((f) => f.filter((_, i) => !quitar.includes(i)));
      if (h.nombre === 'Esquema') h.datos[1][1] = 2;
    });
  };
  const nuevas = ['CodigosBarras', 'Lotes', 'MovLotes', 'Proveedores', 'MovProveedores', 'Ingresos', 'IngresosDetalle', 'Recepciones', 'Aportes'];
  [e.ssA, e.ssB].forEach((id) => vieja(id, nuevas, { Productos: ['kgPorUnidad', 'controlaVencimiento', 'revisar'] }));
  vieja(e.g.central().id, ['Respaldos'], {});
  [...e.g.props.keys()].filter((k) => k.startsWith('ESQUEMA_')).forEach((k) => e.g.props.delete(k));
  e.g.limpiarCache();
  const p = e.oper.ok('productos.catalogo').productos.find((x) => x.productoId === e.cola);
  assert.deepEqual([p.stock, p.kgPorUnidad, p.precio > 0], [10, null, true]);
  assert.equal(e.admin.ok('ingresos.listar').total, 0);
  assert.equal(e.adminB.ok('productos.catalogo').productos.length, 0);
  assert.ok(e.g.planillas.get(e.g.central().id).getSheetByName('Respaldos'));
  const hechas = () => e.g.tabla(e.ssA, 'Auditoria').filter((x) => x.accion === 'ESTRUCTURA_COMPLETADA').length;
  const antes = hechas();
  e.admin.ok('productos.catalogo'); e.g.limpiarCache(); e.admin.ok('productos.catalogo');
  assert.equal(hechas(), antes, 'se completa una sola vez');
});
