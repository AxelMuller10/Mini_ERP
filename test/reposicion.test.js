/** Reposición automática y proveedor por producto (2.4.0). Datos inventados. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenario } = require('./simulador');

const dia = (e, n) => e.g.sandbox.sumarDias_(e.g.sandbox.Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires'), n);
const cerca = (a, b, m) => assert.ok(Math.abs(a - b) < 0.02, m + ': ' + a + ' contra ' + b);

function base() {
  const e = escenario();
  const prod = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad', precio: 100 }, d)).productoId;
  e.cola = prod({ nombre: 'Cola', marca: 'Uno', presentaciones: [{ nombre: 'Pack x6', factor: 6 }, { nombre: 'Pallet', factor: 600 }] });
  e.papa = prod({ nombre: 'Papa', marca: 'Dos' });
  e.queso = prod({ nombre: 'Queso', unidadBase: 'kg' });
  const prv = (d) => e.admin.ok('proveedores.guardar', d).proveedorId;
  e.norte = prv({ nombre: 'Norte', email: 'n@norte.example' });
  e.sur = prv({ nombre: 'Sur', telefono: '11 2345-6789' });
  e.prod = (id) => e.admin.ok('productos.catalogo').productos.find((p) => p.productoId === id);
  e.minimo = (...x) => e.admin.ok('inventario.umbrales', { items: x.map(([productoId, stockMinimo]) => ({ productoId, stockMinimo })) });
  e.contar = (...x) => e.admin.ok('stock.contar', { motivo: 'x', items: x.map(([productoId, contado]) => ({ productoId, contado })) });
  e.asignar = (proveedorId, ...productoIds) => e.admin.ok('productos.asignarProveedor', { proveedorId, productoIds });
  e.t = (n) => e.g.tabla(e.ssA, n);
  /** Venta con fecha pasada: se confirma hoy y se corre la fecha en la planilla. */
  e.vender = (productoId, cantidad, haceDias) => {
    const v = e.admin.ok('ventas.confirmar', { canalId: 'mostrador', entrega: 'RETIRO', items: [{ productoId, cantidad }], totalEsperado: cantidad * 100, pagos: [{ medioId: 'efectivo', importe: cantidad * 100 }], avisosAceptados: ['STOCK_INSUFICIENTE'] });
    [['Ventas', 'ventaId'], ['MovStock', 'refId']].forEach(([n, clave]) => {
      const h = e.g.planillas.get(e.ssA).getSheetByName(n);
      h.datos.filter((f) => f[h.datos[0].indexOf(clave)] === v.ventaId).forEach((f) => { f[h.datos[0].indexOf('fecha')] = dia(e, -haceDias); });
    });
    e.g.limpiarCache();
    return v.ventaId;
  };
  /** Una venta por semana, de la más vieja a la última. */
  e.semanas = (id, y) => y.map((c, i) => (c ? e.vender(id, c, 1 + 7 * (y.length - 1 - i) + 6) : null));
  e.sugerir = () => e.admin.ok('pedidos.sugerir');
  return e;
}

test('reposición: la regresión sigue la tendencia y el punto cubre la demora más el colchón', () => {
  const e = base();
  e.semanas(e.cola, [8, 10, 12, 14, 16, 18, 20, 22, 24]); // recta exacta: sube 2 por semana, sin desvío
  const r = e.prod(e.cola).repo;
  assert.deepEqual([r.semanas, r.diario, r.tendencia], [9, 3.2, 0.4]);
  cerca(r.calc.venta, 26, 'próxima semana');
  assert.equal(r.calc.margen, 0);
  assert.equal(r.punto, 26, '5 días hábiles de demora: una semana');
  const h = 4; // demora 5 + 15 de venta = 20 días hábiles
  cerca(r.calc.ventaTotal, h * (25 + h), 'integral de la recta');
  e.minimo([e.cola, 15]);
  assert.equal(e.prod(e.cola).repo.punto, 41, 'el stock mínimo se suma como colchón');
  e.asignar(e.norte, e.cola);
  const n = e.admin.ok('proveedores.listar').find((p) => p.proveedorId === e.norte);
  e.admin.ok('proveedores.guardar', Object.assign({}, n, { diasEntrega: 10 }));
  assert.equal(e.prod(e.cola).repo.punto, 26 + 28 + 15, 'manda la demora del proveedor');
  cerca(e.prod(e.cola).repo.calc.ventaTotal, 8 * (25 + 8), 'con 10 días de demora trae para 30');
  e.admin.ok('proveedores.guardar', Object.assign({}, n, { version: 2, diasEntrega: 1 }));
  cerca(e.prod(e.cola).repo.calc.ventaTotal, 3.2 * (25 + 3.2), 'con 1 día trae para 15, no para 3');
  assert.equal(e.admin.falla('proveedores.guardar', Object.assign({}, n, { version: 3, diasEntrega: -1 })).codigo, 'DATO_INVALIDO');
});

test('reposición: con ventas variables el margen reemplaza al mínimo si es mayor; más confianza, más stock', () => {
  const e = base();
  e.semanas(e.cola, [10, 30, 5, 25, 12, 33, 8, 21, 15, 28]);
  const a = e.prod(e.cola).repo;
  assert.ok(a.calc.margen > 10);
  assert.equal(a.punto, Math.ceil(a.calc.venta + a.calc.margen));
  e.minimo([e.cola, 1]);
  assert.equal(e.prod(e.cola).repo.punto, a.punto);
  e.admin.ok('config.guardar', { reposicion: { diasEntrega: 5, diasCobertura: 15, confianza: 98 } });
  assert.ok(e.prod(e.cola).repo.punto > a.punto);
  assert.equal(e.admin.falla('config.guardar', { reposicion: { diasEntrega: 5, diasCobertura: 15, confianza: 50 } }).codigo, 'DATO_INVALIDO');
});

test('reposición: hasta los 60 días manda el mínimo; una tendencia en baja no da ventas negativas; una anulada no cuenta', () => {
  const e = base();
  e.minimo([e.papa, 6]);
  e.semanas(e.papa, [5, 6, 7]);
  e.vender(e.papa, 1, 59);
  assert.deepEqual([e.prod(e.papa).repo.calc, e.prod(e.papa).repo.punto, e.prod(e.papa).repo.objetivo], [null, 6, 12]);
  e.vender(e.papa, 1, 60);
  assert.ok(e.prod(e.papa).repo.calc, 'a los 60 días del primer movimiento calcula');
  assert.deepEqual([e.prod(e.cola).repo.punto, e.prod(e.cola).situacion], [null, 'SIN_STOCK']);
  const ids = e.semanas(e.cola, [80, 70, 60, 50, 40, 30, 20, 10, 0]);
  const r = e.prod(e.cola).repo;
  assert.ok(r.calc.venta === 0 && r.calc.ventaTotal === 0 && r.objetivo >= 0);
  e.admin.ok('ventas.anular', { id: ids[0], motivo: 'x' });
  assert.notEqual(e.prod(e.cola).repo.diario, r.diario, 'anular descarta el historial guardado');
  e.vender(e.cola, 500, 0);
  assert.deepEqual([e.prod(e.cola).repo.semanas, e.prod(e.cola).repo.dias], [8, 63], 'el día en curso no entra');
});

test('proveedor por producto: de a uno, de a varios y por CSV; cada empresa, los suyos', () => {
  const e = base();
  assert.equal(e.asignar(e.norte, e.cola, e.papa).cambiados, 2);
  assert.equal(e.prod(e.papa).proveedorId, e.norte);
  assert.equal(e.admin.falla('productos.asignarProveedor', { proveedorId: e.norte, productoIds: [e.cola] }).codigo, 'DATO_INVALIDO');
  assert.equal(e.oper.falla('productos.asignarProveedor', { proveedorId: e.sur, productoIds: [e.cola] }).codigo, 'SIN_PERMISO');
  assert.equal(e.adminB.falla('productos.asignarProveedor', { proveedorId: e.norte, productoIds: [e.cola] }).codigo, 'DATO_INVALIDO');
  const deOper = e.oper.ok('productos.catalogo');
  assert.deepEqual([deOper.proveedores.length, 'proveedorId' in deOper.productos[0]], [0, false]);
  const p = e.prod(e.papa);
  e.admin.ok('productos.guardar', Object.assign({}, p, { proveedorId: e.sur, stockMinimo: 4 }));
  assert.deepEqual([e.prod(e.papa).proveedorId, e.prod(e.papa).stockMinimo], [e.sur, 4]);
  const filas = [{ nombre: 'Papa', marca: 'Dos', proveedor: 'NORTE', stockMinimo: 9 }, { nombre: 'Nuevo', precio: 1, proveedor: 'Sur' }];
  const rev = e.admin.ok('productos.revisarImportacion', { filas, actualizar: true });
  assert.deepEqual(rev[0].cambios, [{ campo: 'Stock mínimo', antes: 4, despues: 9 }, { campo: 'Proveedor', antes: 'Sur', despues: 'Norte' }]);
  filas[0].version = rev[0].version;
  e.admin.ok('productos.importar', { filas, actualizar: true });
  assert.deepEqual([e.prod(e.papa).proveedorId, e.prod(e.papa).stockMinimo], [e.norte, 9]);
  assert.match(e.admin.ok('productos.revisarImportacion', { filas: [{ nombre: 'Z', proveedor: 'Fantasma' }] })[0].errores[0], /Fantasma/);
  e.asignar(null, e.papa);
  assert.equal(e.prod(e.papa).proveedorId, null);
});

test('pedidos sugeridos: agrupa por proveedor, redondea al pack, descuenta lo pedido y sigue sin enviar nada', () => {
  const e = base();
  e.minimo([e.cola, 20], [e.papa, 5], [e.queso, 2.5]);
  e.contar([e.cola, 13], [e.papa, 6], [e.queso, 1]);
  e.asignar(e.norte, e.cola, e.papa); e.asignar(e.sur, e.queso);
  let s = e.sugerir();
  assert.deepEqual(s.proveedores.map((p) => [p.nombre, p.items.map((i) => [i.nombre, i.falta, i.cantidad, !!i.presentacionId])]), [['Norte', [['Cola', 27, 5, true]]], ['Sur', [['Queso', 4, 4, false]]]]);
  const destinos = s.proveedores.map((p) => ({ proveedorId: p.proveedorId, canal: p.conCorreo ? 'EMAIL' : 'WHATSAPP', items: p.items }));
  const r = e.admin.ok('pedidos.guardar', { destinos });
  const [a, b] = r.pedidos.map((p) => e.admin.ok('pedidos.detalle', { pedidoId: p.pedidoId }));
  assert.ok(a.envio.mensaje.includes('- Cola (Uno): 5 × Pack x6') && !a.envio.mensaje.includes('Queso'));
  assert.ok(b.envio.mensaje.includes('- Queso: 4 kg') && !b.envio.mensaje.includes('Cola'));
  assert.deepEqual([a.pedido.estado, b.pedido.estado, e.g.estado.correos.length], ['PENDIENTE', 'PENDIENTE', 0]);
  s = e.sugerir();
  assert.deepEqual([s.proveedores.length, s.sinProveedor.length], [0, 0], 'lo ya pedido no se vuelve a pedir');
  e.admin.ok('pedidos.descartar', { pedidoId: b.pedido.pedidoId, version: 1 });
  assert.deepEqual(e.sugerir().proveedores.map((p) => p.nombre), ['Sur']);
  // Enviado y recibido en parte: el pedido deja de contar y queda lo pendiente del ingreso.
  e.admin.ok('pedidos.confirmar', { pedidoId: a.pedido.pedidoId, version: 1, destino: a.envio.destino, mensaje: a.envio.mensaje });
  assert.equal(e.sugerir().proveedores.length, 1);
  e.admin.ok('ingresos.confirmar', { proveedorId: e.norte, items: [{ productoId: e.cola, cantidad: 6, recibida: 1 }], pagos: [] });
  const x = e.sugerir().proveedores.find((p) => p.nombre === 'Norte').items[0];
  assert.deepEqual([x.stock, x.camino, x.falta, x.presentacionId, x.cantidad], [14, 5, 21, null, 21], 'y propone la unidad de la última compra');
  e.asignar(null, e.queso);
  assert.deepEqual(e.sugerir().sinProveedor.map((i) => i.nombre), ['Queso']);
  assert.equal(e.oper.falla('pedidos.sugerir').codigo, 'SIN_PERMISO');
});

test('pedidos sugeridos: completa el viaje con lo que está por faltar, pero no viaja solo por eso', () => {
  const e = base();
  [e.cola, e.papa].forEach((id) => e.semanas(id, [10, 10, 10, 10, 10, 10, 10, 10, 10]));
  e.asignar(e.norte, e.cola, e.papa); // cada uno: repone en 10, hasta 40
  e.contar([e.cola, 20], [e.papa, 24]);
  assert.equal(e.sugerir().proveedores.length, 0, 'ninguno llegó a su punto');
  e.contar([e.cola, 9]);
  const [p] = e.sugerir().proveedores;
  assert.deepEqual([p.demora, p.cobertura, p.items.map((i) => [i.nombre, i.completa, i.falta])], [5, 15, [['Cola', false, 31], ['Papa', true, 16]]]);
  e.contar([e.papa, 26]);
  assert.deepEqual(e.sugerir().proveedores[0].items.map((i) => i.nombre), ['Cola'], 'lo que alcanza para más de la mitad del período no se suma');
});

test('actualizar desde la 2.3.0: el punto cargado a mano pasa a stock mínimo y ninguna columna vieja se pierde', () => {
  const e = base();
  const h = e.g.planillas.get(e.ssA).getSheetByName('Productos');
  const cab = h.datos[0];
  const n = cab.length;
  h.datos.forEach((f, i) => { while (f.length < n) f.push(''); f.push(...(i === 0 ? ['stockSeguridad', 'puntoReposicion', 'stockObjetivo'] : i === 1 ? [3, 12, 40] : i === 2 ? ['', 7, ''] : ['', '', ''])); });
  h.datos[2][cab.indexOf('stockMinimo')] = 2;
  e.g.planillas.get(e.ssA).getSheetByName('Esquema').datos[1][1] = 5;
  e.g.props.set('ESQUEMA_' + e.A, '5'); e.g.limpiarCache();
  assert.deepEqual([e.prod(e.cola).stockMinimo, e.prod(e.papa).stockMinimo, e.prod(e.queso).stockMinimo], [12, 2, null]);
  assert.ok(!('stockSeguridad' in e.prod(e.cola)));
  e.admin.ok('productos.guardar', Object.assign({}, e.prod(e.cola), { nombre: 'Cola 2' }));
  const c = e.t('Productos')[0];
  assert.deepEqual([c.nombre, c.stockSeguridad, c.puntoReposicion, c.stockObjetivo, c.stockMinimo], ['Cola 2', 3, 12, 40, 12]);
});
