const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { escenario } = require('./simulador');

function base() {
  const e = escenario();
  const p = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d)).productoId;
  e.cola = p({ sku: 'COLA', nombre: 'Demo cola', precio: 1000, costo: 600, puntoReposicion: 5, presentaciones: [{ nombre: 'Pack x6', factor: 6, precio: 5500 }] });
  e.agua = p({ sku: 'AGUA', nombre: 'Demo agua', precio: 333.33 });
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 20 }, { productoId: e.agua, contado: 10 }] });
  e.pack = e.admin.ok('productos.catalogo').productos.find((x) => x.productoId === e.cola).presentaciones[0].presentacionId;
  e.stock = (id) => e.admin.ok('productos.catalogo').productos.find((x) => x.productoId === id).stock;
  e.venta = (o) => Object.assign({ canalId: 'mostrador', entrega: 'RETIRO' }, o);
  e.cli = e.admin.ok('clientes.guardar', { nombre: 'Kiosco demo', limiteCredito: 3000 }).clienteId;
  return e;
}

test('1 y 2. inventario inicial y venta con stock suficiente, por unidad y por pack', () => {
  const e = base();
  assert.equal(e.stock(e.cola), 20);
  const v = e.oper.ok('ventas.confirmar', e.venta({
    items: [{ productoId: e.cola, cantidad: 2 }, { productoId: e.cola, presentacionId: e.pack, cantidad: 1 }],
    pagos: [{ medioId: 'efectivo', importe: 7500 }], totalEsperado: 7500
  }));
  assert.equal(v.numero, 1);
  assert.equal(v.pendiente, 0);
  assert.equal(e.stock(e.cola), 12);
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
});

test('3. stock insuficiente: avisa, no bloquea y queda negativo', () => {
  const e = base();
  const d = e.venta({ items: [{ productoId: e.agua, cantidad: 12 }], pagos: [{ medioId: 'efectivo', importe: 3999.96 }], totalEsperado: 3999.96 });
  const op = crypto.randomUUID();
  const err = e.oper.falla('ventas.confirmar', d, op);
  assert.equal(err.codigo, 'REQUIERE_CONFIRMACION');
  assert.equal(err.detalle[0].tipo, 'STOCK_INSUFICIENTE');
  assert.equal(e.stock(e.agua), 10);
  e.oper.ok('ventas.confirmar', Object.assign({ avisosAceptados: ['STOCK_INSUFICIENTE'] }, d), op);
  assert.equal(e.stock(e.agua), -2);
  assert.equal(e.admin.ok('inicio.resumen').stock.negativos.length, 1);
});

test('4, 5 y 6. descuentos por línea y global: el reparto suma exacto', () => {
  const e = base();
  const v = e.admin.ok('ventas.confirmar', e.venta({
    items: [{ productoId: e.cola, cantidad: 3, descuentoTipo: 'PORCENTAJE', descuentoValor: 10 }, { productoId: e.agua, cantidad: 1 },
      { productoId: e.agua, cantidad: 2, descuentoTipo: 'IMPORTE', descuentoValor: 66.66 }],
    descuentoGlobalPorc: 7, pagos: [{ medioId: 'efectivo', importe: 3379 }], totalEsperado: 3379
  }));
  // 2700 + 333,33 + 600 = 3633,33; 7 % = 254,33; total 3379,00
  assert.equal(v.total, 3379);
  const det = e.admin.ok('ventas.detalle', { ventaId: v.ventaId });
  const suma = (k) => Math.round(det.lineas.reduce((a, l) => a + l[k] * 100, 0)) / 100;
  assert.equal(suma('neto'), 3379);
  assert.equal(suma('descuentoGlobal'), 254.33);
});

test('descuentos: el operador no supera el máximo; el administrador lo configura', () => {
  const e = base();
  const d = e.venta({ items: [{ productoId: e.cola, cantidad: 1, descuentoTipo: 'PORCENTAJE', descuentoValor: 10 }], pagos: [{ medioId: 'efectivo', importe: 900 }], totalEsperado: 900 });
  assert.equal(e.oper.falla('ventas.confirmar', d).codigo, 'DESCUENTO_NO_AUTORIZADO');
  e.admin.ok('config.guardar', { ventas: { descuentoMaxPorc: 10 } });
  e.oper.ok('ventas.confirmar', d);
  // línea 10 % + global 5 % supera el 10 % combinado
  assert.equal(e.oper.falla('ventas.confirmar', Object.assign({}, d, { descuentoGlobalPorc: 5, totalEsperado: 855, pagos: [{ medioId: 'efectivo', importe: 855 }] })).codigo, 'DESCUENTO_NO_AUTORIZADO');
});

test('7, 8, 9 y 10. pago combinado, saldo a cuenta corriente y cobro parcial', () => {
  const e = base();
  const v = e.oper.ok('ventas.confirmar', e.venta({
    clienteId: e.cli, items: [{ productoId: e.cola, cantidad: 4 }],
    pagos: [{ medioId: 'efectivo', importe: 1000 }, { medioId: 'transferencia', importe: 500 }], totalEsperado: 4000
  }));
  assert.equal(v.pendiente, 2500);
  assert.equal(e.oper.ok('clientes.cuenta', { clienteId: e.cli }).cliente.saldo, 2500);
  const c = e.oper.ok('cobros.registrar', { clienteId: e.cli, pagos: [{ medioId: 'mercadopago', importe: 1000 }] });
  assert.equal(c.saldo, 1500);
  const saldos = Object.fromEntries(e.admin.ok('caja.movimientos').saldos.map((s) => [s.medio, s.saldo]));
  assert.equal(saldos['Efectivo'], 1000);
  assert.equal(saldos['Transferencia bancaria'], 500);
  assert.equal(saldos['Mercado Pago'], 1000);
  e.admin.ok('cobros.anular', { id: c.cobroId, motivo: 'Error de carga' });
  assert.equal(e.oper.ok('clientes.cuenta', { clienteId: e.cli }).cliente.saldo, 2500);
  assert.equal(e.admin.falla('cobros.anular', { id: c.cobroId, motivo: 'x' }).codigo, 'YA_ANULADO');
});

test('crédito: exige cliente, avisa al superar el límite y no acepta pagos de más', () => {
  const e = base();
  const items = [{ productoId: e.cola, cantidad: 4 }];
  assert.match(e.oper.falla('ventas.confirmar', e.venta({ items, pagos: [], totalEsperado: 4000 })).mensaje, /cliente registrado/);
  assert.match(e.oper.falla('ventas.confirmar', e.venta({ items, pagos: [{ medioId: 'efectivo', importe: 5000 }], totalEsperado: 4000 })).mensaje, /superan/);
  const d = e.venta({ clienteId: e.cli, items, pagos: [], totalEsperado: 4000 });
  assert.equal(e.oper.falla('ventas.confirmar', d).detalle[0].tipo, 'LIMITE_CREDITO');
  e.oper.ok('ventas.confirmar', Object.assign({ avisosAceptados: ['LIMITE_CREDITO'] }, d));
});

test('14 y 15. ajuste de stock: administrador sí, operador no, y el rechazo queda auditado', () => {
  const e = base();
  assert.equal(e.admin.ok('stock.ajustar', { productoId: e.cola, tipo: 'MERMA', cantidad: 1, presentacionId: e.pack, motivo: 'Rotura' }).stock, 14);
  assert.equal(e.oper.falla('stock.ajustar', { productoId: e.cola, tipo: 'AJUSTE_ENTRADA', cantidad: 5, motivo: 'x' }).codigo, 'SIN_PERMISO');
  assert.equal(e.oper.falla('stock.contar', { items: [{ productoId: e.cola, contado: 99 }], motivo: 'x' }).codigo, 'SIN_PERMISO');
  assert.equal(e.stock(e.cola), 14);
  assert.equal(e.g.tabla(e.ssA, 'Auditoria').filter((a) => a.resultado === 'DENEGADO').length, 2);
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 15 }], motivo: 'Recuento mensual' });
  assert.equal(e.stock(e.cola), 15);
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
});

test('16, 17 y 18. gastos y retiros separados', () => {
  const e = base();
  e.admin.ok('gastos.registrar', { categoriaId: 'combustible', concepto: 'Nafta', importe: 200, medioId: 'efectivo', avisosAceptados: ['SALDO_INSUFICIENTE'] });
  e.admin.ok('retiros.registrar', { socioId: 'socio1', importe: 500, medioId: 'efectivo', avisosAceptados: ['SALDO_INSUFICIENTE'] });
  const r2 = e.admin.ok('retiros.registrar', { socioId: 'socio2', importe: 300, medioId: 'transferencia', avisosAceptados: ['SALDO_INSUFICIENTE'] });
  const r = e.admin.ok('inicio.resumen');
  assert.equal(r.gastosMes, 200);
  assert.deepEqual(r.retirosMes.map((x) => x.importe), [500, 300]);
  assert.equal(e.admin.ok('retiros.listar').diferencia.acumulado, 200);
  e.admin.ok('retiros.anular', { id: r2.retiroId, motivo: 'Duplicado' });
  assert.equal(e.admin.ok('retiros.listar').suma, 500);
  assert.equal(e.oper.falla('retiros.listar').codigo, 'SIN_PERMISO');
  const ro = e.oper.ok('inicio.resumen');
  assert.ok(!('retirosMes' in ro) && !('gastosMes' in ro) && !('margenMes' in ro));
});

test('19. cambiar el precio no altera ventas históricas; una pantalla vieja no vende al precio viejo', () => {
  const e = base();
  const d = e.venta({ items: [{ productoId: e.cola, cantidad: 1 }], pagos: [{ medioId: 'efectivo', importe: 1000 }], totalEsperado: 1000 });
  const v = e.oper.ok('ventas.confirmar', d);
  const p = e.admin.ok('productos.catalogo').productos.find((x) => x.productoId === e.cola);
  e.admin.ok('productos.guardar', Object.assign({}, p, { precio: 1500 }));
  assert.equal(e.admin.ok('ventas.detalle', { ventaId: v.ventaId }).lineas[0].precioBase, 1000);
  assert.equal(e.oper.falla('ventas.confirmar', d).codigo, 'PRECIO_CAMBIADO');
  assert.equal(e.admin.falla('productos.guardar', Object.assign({}, p, { precio: 9 })).codigo, 'CONFLICTO');
});

test('21. reintentos: misma operación no duplica, ni ante error ambiguo de red', () => {
  const e = base();
  const d = e.venta({ items: [{ productoId: e.cola, cantidad: 1 }], pagos: [{ medioId: 'efectivo', importe: 1000 }], totalEsperado: 1000 });
  const op = crypto.randomUUID();
  const a = e.oper.ok('ventas.confirmar', d, op);
  assert.deepEqual(e.oper.ok('ventas.confirmar', d, op), a);
  assert.equal(e.oper.falla('ventas.confirmar', Object.assign({}, d, { observaciones: 'otra' }), op).codigo, 'OPERACION_REUTILIZADA');
  assert.equal(e.admin.falla('ventas.confirmar', d, op).codigo, 'OPERACION_REUTILIZADA');
  // Google aplicó el lote pero la respuesta se perdió
  e.g.estado.fallaDespues = 'timeout';
  e.oper.ok('ventas.confirmar', d);
  // Google no aplicó nada: no queda rastro parcial y se puede reintentar
  const op3 = crypto.randomUUID();
  e.g.estado.fallaAntes = 'Service unavailable';
  assert.equal(e.oper.falla('ventas.confirmar', d, op3).codigo, 'ERROR_ESCRITURA');
  assert.equal(e.stock(e.cola), 18);
  e.oper.ok('ventas.confirmar', d, op3);
  e.g.estado.fallaAntes = 'Quota exceeded 429';
  e.oper.ok('ventas.confirmar', d);
  assert.equal(e.g.tabla(e.ssA, 'Ventas').length, 4);
  assert.equal(e.stock(e.cola), 16);
});

test('anular venta: revierte stock, dinero y cuenta corriente una sola vez', () => {
  const e = base();
  const v = e.oper.ok('ventas.confirmar', e.venta({
    clienteId: e.cli, items: [{ productoId: e.cola, presentacionId: e.pack, cantidad: 1 }], pagos: [{ medioId: 'efectivo', importe: 3000 }], totalEsperado: 5500
  }));
  assert.equal(e.oper.falla('ventas.anular', { id: v.ventaId, motivo: 'x' }).codigo, 'SIN_PERMISO');
  assert.match(e.admin.falla('ventas.anular', { id: v.ventaId }).mensaje, /Motivo/);
  e.admin.ok('ventas.anular', { id: v.ventaId, motivo: 'Cliente desistió' });
  assert.equal(e.admin.falla('ventas.anular', { id: v.ventaId, motivo: 'otra vez' }).codigo, 'YA_ANULADO');
  assert.equal(e.stock(e.cola), 20);
  assert.equal(e.oper.ok('clientes.cuenta', { clienteId: e.cli }).cliente.saldo, 0);
  assert.ok(e.admin.ok('caja.movimientos').saldos.every((s) => s.saldo === 0));
  assert.equal(e.admin.ok('inicio.resumen').ventas.dia.actual, 0);
  assert.equal(e.g.tabla(e.ssA, 'Ventas')[0].total, 5500);
});

test('23. importación: duplicados e inválidos se informan y no se importa nada', () => {
  const e = base();
  const filas = [
    { sku: 'N1', nombre: 'Demo nuevo', marca: 'X', categoria: 'Gaseosas', precio: 100 },
    { sku: 'n1', nombre: 'Demo otro' }, { nombre: '', precio: 5 }, { sku: 'COLA', nombre: 'Demo distinto' }, { nombre: 'Demo mal', precio: -3 }
  ];
  const r = e.admin.ok('productos.revisarImportacion', { filas });
  assert.deepEqual(r.map((x) => x.errores.length > 0), [false, true, true, true, true]);
  assert.equal(e.admin.falla('productos.importar', { filas }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.ok('productos.catalogo').productos.length, 2);
  e.admin.ok('productos.importar', { filas: [filas[0]] });
  const cat = e.admin.ok('productos.catalogo');
  assert.equal(cat.productos.length, 3);
  assert.equal(cat.categorias[0].nombre, 'Gaseosas');
  // Producto que solo tiene precio por caja: se vende por caja y descuenta unidades
  e.admin.ok('productos.importar', { filas: [{ nombre: 'Demo caja', presentacion: 'Caja x24', equivalencia: 24, precioPresentacion: 14100 }] });
  const caja = e.admin.ok('productos.catalogo').productos.find((x) => x.nombre === 'Demo caja');
  e.admin.ok('ventas.confirmar', e.venta({
    items: [{ productoId: caja.productoId, presentacionId: caja.presentaciones[0].presentacionId, cantidad: 2 }],
    pagos: [{ medioId: 'efectivo', importe: 28200 }], totalEsperado: 28200, avisosAceptados: ['STOCK_INSUFICIENTE']
  }));
  assert.equal(e.stock(caja.productoId), -48);
  assert.match(e.oper.falla('ventas.confirmar', e.venta({ items: [{ productoId: caja.productoId, cantidad: 1 }], totalEsperado: 1 })).mensaje, /precio/);
});

test('24. margen e inventario declaran los costos faltantes', () => {
  const e = base();
  e.oper.ok('ventas.confirmar', e.venta({
    items: [{ productoId: e.cola, cantidad: 1 }, { productoId: e.agua, cantidad: 1 }], pagos: [{ medioId: 'efectivo', importe: 1333.33 }], totalEsperado: 1333.33
  }));
  const r = e.admin.ok('inicio.resumen');
  assert.deepEqual(r.margenMes, { estado: 'PARCIAL', margen: 400, ventasConCosto: 1000, ventasSinCosto: 333.33 });
  assert.equal(r.stock.valorCosto, 19 * 600);
  assert.equal(r.stock.sinCosto, 1);
});

test('validaciones: cantidades, importes, fechas y textos', () => {
  const e = base();
  const v = (it, extra) => e.oper.falla('ventas.confirmar', e.venta(Object.assign({ items: [Object.assign({ productoId: e.cola }, it)], pagos: [], totalEsperado: 0 }, extra))).codigo;
  for (const cantidad of [0, -1, '3', null, 1.23456]) assert.equal(v({ cantidad }), 'DATO_INVALIDO');
  assert.equal(v({ cantidad: 1, descuentoTipo: 'PORCENTAJE', descuentoValor: 101 }), 'DATO_INVALIDO');
  assert.equal(v({ cantidad: 1, descuentoTipo: 'IMPORTE', descuentoValor: -5 }), 'DATO_INVALIDO');
  assert.equal(e.admin.falla('gastos.registrar', { categoriaId: 'otros', concepto: 'x', importe: 1, medioId: 'efectivo', fecha: '2999-01-01' }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.falla('gastos.registrar', { categoriaId: 'otros', concepto: 'x', importe: 1, medioId: 'efectivo', fecha: '2026-02-30' }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.falla('gastos.registrar', { categoriaId: 'otros', concepto: 'x', importe: 1, medioId: 'inventado' }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.falla('productos.guardar', { nombre: 'Demo dup', sku: 'cola', unidadBase: 'unidad' }).codigo, 'DUPLICADO');
});

test('una sola escritura por venta: datos, auditoría e idempotencia en el mismo lote', () => {
  const e = base();
  const antes = e.g.estado.lotes;
  const v = e.oper.ok('ventas.confirmar', e.venta({ items: [{ productoId: e.cola, cantidad: 1 }], pagos: [{ medioId: 'efectivo', importe: 1000 }], totalEsperado: 1000 }));
  assert.equal(e.g.estado.lotes - antes, 1);
  assert.ok(e.g.tabla(e.ssA, 'Auditoria').some((a) => a.accion === 'VENTA_CONFIRMADA' && a.entidadId === v.ventaId && a.usuarioEmail === 'emp@gmail.com'));
});
