const test = require('node:test');
const assert = require('node:assert/strict');
const { escenario } = require('./simulador');

function base() {
  const e = escenario();
  const p = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d)).productoId;
  e.cola = p({ nombre: 'Demo cola', precio: 1000, costo: 600, presentaciones: [{ nombre: 'Pack x6', factor: 6, precio: 5500 }] });
  e.papa = p({ nombre: 'Demo papas', precio: 333.33 });
  e.pack = e.admin.ok('productos.catalogo').productos.find((x) => x.productoId === e.cola).presentaciones[0].presentacionId;
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 100 }, { productoId: e.papa, contado: 100 }] });
  e.cli = e.admin.ok('clientes.guardar', { nombre: 'Cliente demo' }).clienteId;
  e.vender = (total, items, extra = {}, quien = e.oper) => {
    const v = quien.ok('ventas.confirmar', Object.assign({ canalId: 'mostrador', entrega: 'RETIRO', items, totalEsperado: total, pagos: [{ medioId: 'efectivo', importe: total }] }, extra));
    const d = e.admin.ok('ventas.detalle', { ventaId: v.ventaId });
    const suma = (k) => Math.round(d.lineas.reduce((a, l) => a + l[k] * 100, 0));
    assert.equal(suma('neto'), Math.round(total * 100), 'las líneas suman el total');
    return d;
  };
  e.promo = (d) => e.admin.ok('promociones.guardar', d).promocionId;
  e.cant = (n, prod = e.cola, extra = {}) => Object.assign({ productoId: prod, cantidad: n }, extra);
  return e;
}

test('promoción por cantidad: solo desde el mínimo y solo en su presentación; el operador no necesita permiso', () => {
  const e = base();
  const id = e.promo({ nombre: '3 o más', tipo: 'CANTIDAD', productoId: e.cola, cantidadMinima: 3, porcentaje: 10 });
  e.vender(2000, [e.cant(2)]);
  const d = e.vender(2700, [e.cant(3)]);
  assert.equal(d.lineas[0].descuentoTipo, 'PROMOCION');
  assert.equal(d.lineas[0].promocionId, id);
  assert.equal(d.lineas[0].precioBase, 1000);
  assert.equal(d.venta.descuentoAutorizadoPor, null);
  e.vender(16500, [e.cant(3, e.cola, { presentacionId: e.pack })]);
});

test('segunda unidad: descuenta una de cada dos', () => {
  const e = base();
  e.promo({ nombre: '2.ª al 50', tipo: 'SEGUNDA_UNIDAD', productoId: e.cola, porcentaje: 50 });
  e.vender(1000, [e.cant(1)]);
  e.vender(1500, [e.cant(2)]);
  e.vender(4000, [e.cant(5)]);
});

test('no se acumulan: gana la mejor, el manual reemplaza y el global no toca lo promocionado', () => {
  const e = base();
  e.promo({ nombre: 'A', tipo: 'CANTIDAD', productoId: e.cola, cantidadMinima: 2, porcentaje: 10 });
  e.promo({ nombre: 'B', tipo: 'SEGUNDA_UNIDAD', productoId: e.cola, porcentaje: 50 });
  assert.equal(e.vender(1500, [e.cant(2)]).lineas[0].descuentoNombre, 'B');
  const m = e.vender(1900, [e.cant(2, e.cola, { descuentoTipo: 'PORCENTAJE', descuentoValor: 5 })], {}, e.admin);
  assert.equal(m.lineas[0].descuentoTipo, 'PORCENTAJE');
  // global 10 %: 1500 promocionado queda igual; 333,33 baja 33,33
  e.vender(1800, [e.cant(2), e.cant(1, e.papa)], { descuentoGlobalPorc: 10 }, e.admin);
  e.admin.ok('config.guardar', { ventas: { descuentoMaxPorc: 0, globalSobrePromociones: true } });
  e.vender(1650, [e.cant(2), e.cant(1, e.papa)], { descuentoGlobalPorc: 10 }, e.admin);
});

test('el tope del operador se mide sobre lo que él descuenta', () => {
  const e = base();
  e.promo({ nombre: 'A', tipo: 'CANTIDAD', productoId: e.cola, cantidadMinima: 1, porcentaje: 40 });
  e.vender(600, [e.cant(1)]);
  assert.equal(e.oper.falla('ventas.confirmar', {
    canalId: 'mostrador', entrega: 'RETIRO', items: [e.cant(1, e.cola, { descuentoTipo: 'PORCENTAJE', descuentoValor: 40 })], totalEsperado: 600, pagos: [{ medioId: 'efectivo', importe: 600 }]
  }).codigo, 'DESCUENTO_NO_AUTORIZADO');
});

test('combo: precio exacto, descuenta stock de cada componente, no acumula y se revierte al anular', () => {
  const e = base();
  e.promo({ nombre: 'P', tipo: 'CANTIDAD', productoId: e.cola, cantidadMinima: 1, porcentaje: 50 });
  const comboId = e.promo({ nombre: 'Previa', tipo: 'COMBO', precioCombo: 6000, componentes: [{ productoId: e.cola, presentacionId: e.pack, cantidad: 1 }, { productoId: e.papa, cantidad: 3 }] });
  const d = e.vender(18000, [{ comboId, cantidad: 3 }]);
  assert.ok(d.lineas.every((l) => l.descuentoTipo === 'COMBO' && l.promocionId === comboId && l.descuentoNombre === 'Previa'));
  const stock = () => e.admin.ok('productos.catalogo').productos.map((p) => p.stock);
  assert.deepEqual(stock(), [82, 91]);
  // combo + suelto con global: solo alcanza al suelto que no está en promoción
  e.vender(6300, [{ comboId, cantidad: 1 }, e.cant(1, e.papa)], { descuentoGlobalPorc: 10 }, e.admin);
  e.admin.ok('ventas.anular', { id: d.venta.ventaId, motivo: 'x' });
  assert.deepEqual(stock(), [94, 96]);
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
  assert.match(e.oper.falla('ventas.confirmar', { canalId: 'mostrador', entrega: 'RETIRO', items: [{ comboId, cantidad: 1.5 }], totalEsperado: 1 }).mensaje, /decimales/);
});

test('combo más caro que los productos sueltos: no se crea, y si los precios bajan se cobra lo menor', () => {
  const e = base();
  const comp = [{ productoId: e.cola, cantidad: 1 }, { productoId: e.papa, cantidad: 1 }];
  assert.match(e.admin.falla('promociones.guardar', { nombre: 'X', tipo: 'COMBO', precioCombo: 1333.33, componentes: comp }).mensaje, /menos/);
  const comboId = e.promo({ nombre: 'X', tipo: 'COMBO', precioCombo: 1300, componentes: comp });
  const p = e.admin.ok('productos.catalogo').productos[0];
  e.admin.ok('productos.guardar', Object.assign({}, p, { precio: 500 }));
  e.vender(833.33, [{ comboId, cantidad: 1 }]);
});

test('vigencia: futura, vencida o inactiva no se aplica', () => {
  const e = base();
  const c = { nombre: 'V', tipo: 'CANTIDAD', productoId: e.cola, cantidadMinima: 1, porcentaje: 50 };
  e.promo(Object.assign({}, c, { desde: '2999-01-01' }));
  e.promo(Object.assign({}, c, { hasta: '2020-01-01' }));
  e.promo(Object.assign({}, c, { estado: 'INACTIVO' }));
  e.vender(1000, [e.cant(1)]);
  assert.equal(e.oper.ok('productos.catalogo').promociones.length, 0);
  assert.match(e.admin.falla('promociones.guardar', Object.assign({}, c, { desde: '2026-02-01', hasta: '2026-01-01' })).mensaje, /anterior/);
  assert.equal(e.oper.falla('promociones.guardar', c).codigo, 'SIN_PERMISO');
});

test('precio por cliente: solo para ese cliente y presentación; compite con promociones; se puede quitar', () => {
  const e = base();
  e.admin.ok('precios.guardar', { clienteId: e.cli, productoId: e.cola, precio: 800 });
  const d = e.vender(1600, [e.cant(2)], { clienteId: e.cli });
  assert.equal(d.lineas[0].descuentoTipo, 'PRECIO_CLIENTE');
  assert.equal(d.lineas[0].precioBase, 1000);
  e.vender(2000, [e.cant(2)]);
  e.vender(5500, [e.cant(1, e.cola, { presentacionId: e.pack })], { clienteId: e.cli });
  e.promo({ nombre: '2.ª al 50', tipo: 'SEGUNDA_UNIDAD', productoId: e.cola, porcentaje: 50 });
  e.vender(1500, [e.cant(2)], { clienteId: e.cli });
  e.vender(800, [e.cant(1)], { clienteId: e.cli });
  assert.match(e.admin.falla('precios.guardar', { clienteId: e.cli, productoId: e.cola, precio: 1000 }).mensaje, /menor/);
  assert.equal(e.oper.falla('precios.guardar', { clienteId: e.cli, productoId: e.cola, precio: 1 }).codigo, 'SIN_PERMISO');
  e.admin.ok('precios.guardar', { clienteId: e.cli, productoId: e.cola, precio: null });
  assert.equal(e.oper.ok('precios.cliente', { clienteId: e.cli }).length, 0);
});

test('caja: saldo inicial único, pase entre medios sin cambiar el total y arqueo con y sin ajuste', () => {
  const e = base();
  const saldo = (id) => e.admin.ok('caja.movimientos').saldos.find((s) => s.medioId === id).saldo;
  e.admin.ok('caja.mover', { tipo: 'SALDO_INICIAL', medioId: 'efectivo', importe: 5000 });
  assert.equal(e.admin.falla('caja.mover', { tipo: 'SALDO_INICIAL', medioId: 'efectivo', importe: 1 }).codigo, 'DUPLICADO');
  e.admin.ok('caja.mover', { tipo: 'PASE', medioId: 'efectivo', destinoId: 'transferencia', importe: 2000 });
  assert.deepEqual([saldo('efectivo'), saldo('transferencia')], [3000, 2000]);
  assert.equal(e.admin.falla('caja.mover', { tipo: 'PASE', medioId: 'efectivo', destinoId: 'efectivo', importe: 1 }).codigo, 'DATO_INVALIDO');
  const item = (contado, esperadoVisto) => ({ items: [{ medioId: 'efectivo', contado, esperadoVisto }] });
  assert.equal(e.admin.falla('caja.arquear', item(2900, 5000)).codigo, 'CONFLICTO');
  e.admin.ok('caja.arquear', item(2900, 3000));
  assert.equal(saldo('efectivo'), 3000);
  assert.match(e.admin.falla('caja.arquear', Object.assign(item(2900, 3000), { ajustar: true })).mensaje, /motivo/);
  e.admin.ok('caja.arquear', Object.assign(item(2900, 3000), { ajustar: true, observaciones: 'Faltante' }));
  assert.equal(saldo('efectivo'), 2900);
  const a = e.admin.ok('caja.arqueos').filas;
  assert.deepEqual(a.map((x) => [x.diferencia, x.ajustado]), [[-100, true], [-100, false]]);
  assert.equal(e.oper.falla('caja.arquear', item(1, 2900)).codigo, 'SIN_PERMISO');
  const r = e.admin.ok('inicio.resumen');
  assert.equal(r.gastosMes, 0);
  assert.equal(r.ventas.dia.actual, 0);
});

test('actualizar una empresa creada con el esquema 1 suma lo nuevo sin tocar ventas', () => {
  const e = base();
  e.vender(1000, [e.cant(1)]);
  const ss = e.g.planillas.get(e.ssA);
  ['Promociones', 'PreciosCliente', 'Arqueos'].forEach((n) => ss.deleteSheet(ss.getSheetByName(n)));
  ss.getSheetByName('VentasDetalle').datos.forEach((f) => { f.length = 19; });
  ss.getSheetByName('Esquema').datos[1][1] = 1;
  e.g.estado.emailActivo = 'dueno@gmail.com';
  const r = e.plat.ok('plataforma.repararEmpresa', { empresaId: e.A });
  e.g.estado.emailActivo = '';
  assert.deepEqual(r.problemas, []);
  assert.match(r.cambios.shift(), /^respaldo previo: RUNO antes de la /);
  assert.deepEqual(r.cambios, ['VentasDetalle: promocionId, descuentoNombre', 'hoja Promociones', 'hoja PreciosCliente', 'hoja Arqueos']);
  assert.equal(e.g.tabla(e.ssA, 'Esquema')[0].valor, 5);
  assert.equal(e.g.tabla(e.ssA, 'VentasDetalle')[0].neto, 1000);
  e.vender(1000, [e.cant(1)]);
});
