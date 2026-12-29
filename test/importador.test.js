/** Importación de ventas externas y preparación fiscal (2.1.0). Los CSV de test/ejemplos son inventados e imitan formatos distintos. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { escenario, cliente } = require('./simulador');

const csv = (n) => fs.readFileSync(path.join(__dirname, 'ejemplos', n), 'utf8');
const A = csv('a-renglones-punto-y-coma.csv'), B = csv('b-coma-punto-decimal.csv'), C = csv('c-sin-numero-tabulado.csv');
const AVISOS = ['STOCK_INSUFICIENTE', 'IMPORTACION_PARCIAL'];

/** Fija el reloj del simulador en diciembre de 2026, para que las fechas de los ejemplos no dependan del día en que se corre. */
function base() {
  const e = escenario();
  vm.runInContext('{ const R = Date; Date = class extends R { constructor(...a) { a.length ? super(...a) : super("2026-12-29T15:00:00Z"); } static now() { return new R("2026-12-29T15:00:00Z").getTime(); } }; }', e.g.sandbox);
  const fijo = vm.runInContext('Date', e.g.sandbox).now();
  e.g.tabla(e.g.central().id, 'Sesiones').forEach((s) => assert.ok(new Date(s.venceEn).getTime() > fijo - 9e10));
  const p = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d)).productoId;
  e.cola = p({ nombre: 'Demo cola', sku: 'COLA-1', precio: 1000, costo: 600, presentaciones: [{ nombre: 'Pack x6', factor: 6, precio: 5500 }] });
  e.queso = p({ nombre: 'Demo queso', sku: 'QUE-9', unidadBase: 'kg', precio: 6550 });
  e.papa = p({ nombre: 'Demo papas', sku: 'PAP-1', precio: 500 });
  e.prod = (id) => e.admin.ok('productos.catalogo').productos.find((x) => x.productoId === id);
  e.admin.ok('codigos.vincular', { codigo: '7790001000026', productoId: e.cola, presentacionId: e.prod(e.cola).presentaciones[0].presentacionId });
  e.admin.ok('stock.contar', { items: [{ productoId: e.cola, contado: 100 }, { productoId: e.queso, contado: 20 }, { productoId: e.papa, contado: 50 }] });
  e.sur = e.admin.ok('clientes.guardar', { nombre: 'Kiosco Sur' }).clienteId;
  e.t = (n) => e.g.tabla(e.ssA, n);
  e.stock = () => [e.cola, e.queso, e.papa].map((id) => e.prod(id).stock);
  e.saldo = (medio) => e.admin.ok('caja.movimientos').saldos.find((s) => s.medio === medio).saldo;
  e.deuda = (id) => e.admin.ok('clientes.listar').find((c) => c.clienteId === id).saldo;
  e.pedido = (texto, sistema, cambios = {}, extra = {}) => ({ texto, sistema, nombreArchivo: sistema + '.csv', mapeo: Object.assign(e.admin.ok('importacion.leer', { texto, sistema }).mapeo, cambios), ...extra });
  return e;
}
const cuenta = (r) => [r.resumen.nuevas, r.resumen.duplicadas, r.resumen.conError];
const porNumero = (r, n) => r.comprobantes.find((c) => c.numero === n);

test('1. migración sobre datos previos: respaldo antes, nada se borra ni cambia, y repetirla no hace nada', () => {
  const e = escenario();
  const prod = e.admin.ok('productos.guardar', { nombre: 'Demo cola', unidadBase: 'unidad', precio: 1000 }).productoId;
  const prv = e.admin.ok('proveedores.guardar', { nombre: 'P' }).proveedorId;
  e.admin.ok('ingresos.confirmar', { proveedorId: prv, items: [{ productoId: prod, cantidad: 10, costoUnitario: 5 }], adicionales: [{ concepto: 'Flete', importe: 7 }], pagos: [] });
  const vender = () => e.oper.ok('ventas.confirmar', { canalId: 'mostrador', entrega: 'RETIRO', items: [{ productoId: prod, cantidad: 1 }], totalEsperado: 1000, pagos: [{ medioId: 'efectivo', importe: 1000 }], avisosAceptados: ['STOCK_INSUFICIENTE'] });
  const v1 = vender(); vender();
  e.admin.ok('ventas.anular', { id: v1.ventaId, motivo: 'x' });
  // Deja la planilla como la 2.0.1: columnas fiscales viejas, sin las nuevas; categorías de gasto sin fletes; y una hoja vacía de la persona.
  const ss = e.g.planillas.get(e.ssA);
  const quitar = (hoja, cols) => { const h = ss.getSheetByName(hoja); const n = cols.map((c) => h.datos[0].indexOf(c)); h.datos = h.datos.map((f) => f.filter((_, i) => !n.includes(i))); };
  quitar('Ventas', ['origen', 'comprobante_externo', 'sistema_origen', 'hash_importacion', 'lote_importacion_id', 'estado_fiscal', 'cae_o_comprobante_fiscal', 'fecha_sync_fiscal', 'error_fiscal', 'reintentos_fiscales', 'solo_registro']);
  ss.getSheetByName('Ventas').datos.forEach((f, i) => { while (f.length < 25) f.push(''); f.push(i ? 'NO_APLICA' : 'sincEstado'); });
  quitar('Gastos', ['refTipo', 'refId']);
  ss.getSheetByName('Gastos').datos.length = 1;
  ['Importaciones_Ventas', 'Alias_Productos_Externos', 'Config_Fiscal_Futura'].forEach((n) => ss.deleteSheet(ss.getSheetByName(n)));
  const cfg = ss.getSheetByName('Config');
  cfg.datos = cfg.datos.filter((f) => f[0] !== 'importacion');
  const gasto = cfg.datos.find((f) => f[0] === 'categoriasGasto');
  gasto[1] = JSON.stringify(JSON.parse(gasto[1]).filter((c) => c.id !== 'fletes').concat({ id: 'propia', nombre: 'Propia', activo: true }));
  ss.getSheetByName('Esquema').datos[1][1] = 3;
  ss.insertSheet('Notas de Ana');
  const viejo = () => e.g.props.set('ESQUEMA_' + e.A, '3');
  viejo(); e.g.limpiarCache();
  const foto = () => ss.hojas.filter((h) => !['Auditoria', 'Operaciones', 'Esquema', 'Config'].includes(h.nombre)).map((h) => [h.nombre, h.datos.map((f) => f.slice())]);
  const antes = foto();
  const nPlanillas = e.g.planillas.size;

  // Sin respaldo no se toca nada
  const copiar = ss.copy;
  ss.copy = () => { throw new Error('Drive lleno'); };
  assert.equal(e.admin.falla('ventas.listar').codigo, 'RESPALDO_FALLIDO');
  assert.deepEqual(foto(), antes);
  assert.equal(ss.getSheetByName('Esquema').datos[1][1], 3);
  ss.copy = copiar; e.g.limpiarCache();

  const ventas = e.admin.ok('ventas.listar').filas;
  assert.equal(ventas.length, 2);
  assert.equal(e.g.planillas.size, nPlanillas + 1);
  const res = e.g.tabla(e.g.central().id, 'Respaldos').slice(-1)[0];
  assert.deepEqual([res.empresaId, res.resultado, /^RUNO antes de la 2\.4\.0/.test(res.nombre)], [e.A, 'OK', true]);
  const copia = e.g.planillas.get(res.spreadsheetId);
  assert.equal(copia.getSheetByName('Ventas').datos[0].includes('origen'), false, 'el respaldo es de antes de tocar columnas');
  antes.forEach(([n, filas]) => {
    const ahora = ss.getSheetByName(n).datos;
    assert.equal(ahora.length, filas.length, n);
    filas.forEach((f, i) => assert.deepEqual(ahora[i].slice(0, f.length), f, n + ' fila ' + (i + 1) + ': mismas columnas, mismo orden, mismos valores'));
  });
  assert.ok(ss.getSheetByName('Notas de Ana'), 'no se borran hojas ajenas');
  assert.deepEqual(e.g.tabla(e.ssA, 'Ventas').map((v) => [v.origen, v.estado_fiscal, v.reintentos_fiscales, v.total, v.estado, v.sincEstado]),
    [['RUNO', 'NO_FISCAL', 0, 1000, 'ANULADA', 'NO_APLICA'], ['RUNO', 'NO_FISCAL', 0, 1000, 'CONFIRMADA', 'NO_APLICA']]);
  const cats = e.admin.ok('config.leer').categoriasGasto.map((c) => c.id);
  assert.deepEqual(cats.slice(-2), ['propia', 'fletes']);
  assert.equal(e.admin.ok('fiscal.leer').modo_actual, 'SOLO_INTERNO');

  // Segunda y tercera corrida: ni cambios ni respaldos nuevos
  const despues = foto();
  viejo(); e.g.limpiarCache();
  e.admin.ok('ventas.listar');
  e.g.estado.emailActivo = 'dueno@gmail.com';
  assert.match(e.g.sandbox.instalar(), /Los Miller's: sin cambios/);
  e.g.estado.emailActivo = '';
  assert.deepEqual(foto(), despues);
  assert.equal(e.g.planillas.size, nPlanillas + 1);
  vender();
  assert.equal(e.g.tabla(e.ssA, 'Ventas').length, 3);
});

test('restaurar un respaldo de una versión anterior lo vuelve a migrar', () => {
  const e = escenario();
  e.g.estado.emailActivo = 'dueno@gmail.com';
  e.plat.ok('plataforma.respaldar', { empresaId: e.A });
  const r = e.plat.ok('plataforma.respaldos')[0];
  const copia = e.g.planillas.get(e.g.tabla(e.g.central().id, 'Respaldos').find((x) => x.respaldoId === r.respaldoId).spreadsheetId);
  copia.getSheetByName('Esquema').datos[1][1] = 3;
  copia.deleteSheet(copia.getSheetByName('Config_Fiscal_Futura'));
  e.plat.ok('plataforma.restaurar', { respaldoId: r.respaldoId });
  e.g.estado.emailActivo = '';
  assert.equal(e.admin.ok('fiscal.leer').modo_actual, 'SOLO_INTERNO');
  const id = e.g.tabla(e.g.central().id, 'Empresas').find((x) => x.empresaId === e.A).spreadsheetId;
  assert.equal(e.g.tabla(id, 'Esquema')[0].valor, 6);
});

test('mapeo sugerido: separador, títulos, decimales, fechas y filas que continúan, para tres formatos distintos', () => {
  const e = base();
  const a = e.admin.ok('importacion.leer', { texto: A });
  assert.deepEqual(a.mapeo.columnas, {
    fecha: 'Fecha', tipo_comprobante: 'Tipo', punto_venta: 'Punto de venta', comprobante_externo: 'Número', sku_o_codigo_barra: 'Código', descripcion: 'Descripción',
    cantidad: 'Cantidad', unidad: 'Unidad', precio_unitario: 'Precio unitario', descuento: 'Bonificación', medio_pago: 'Forma de pago', cliente_opcional: 'Cliente'
  });
  assert.deepEqual([a.separador, a.mapeo.decimal, a.mapeo.ordenFecha, a.mapeo.continuar, a.totalFilas], [';', ',', 'DMA', false, 6]);
  const b = e.admin.ok('importacion.leer', { texto: B });
  assert.deepEqual([b.separador, b.filaEncabezado, b.mapeo.decimal, b.mapeo.ordenFecha, b.mapeo.continuar], [',', 4, '.', 'MDA', true]);
  const c = e.admin.ok('importacion.leer', { texto: C });
  assert.deepEqual([c.separador, c.mapeo.columnas], ['\t', { fecha: 'Día', descripcion: 'Artículo', cantidad: 'Cant', importe_linea: 'Importe' }]);
  // Se guarda por empresa y por sistema, y se reconoce la próxima vez aunque se escriba distinto
  c.mapeo.medioDefecto = 'efectivo';
  e.admin.ok('importacion.guardarMapeo', { sistema: 'Mi Caja', mapeo: c.mapeo });
  const otra = e.admin.ok('importacion.leer', { texto: C, sistema: 'mi caja' });
  assert.deepEqual([otra.deGuardada, otra.mapeo.medioDefecto], [true, 'efectivo']);
  assert.deepEqual(e.adminB.ok('config.leer').importacion.plantillas, []);
});

test('números y fechas: lo dudoso se rechaza, no se adivina', () => {
  const { numeroCsv_: n, fechaCsv_: f } = base().g.sandbox;
  const casos = [['1.234,56', ',', 1234.56], ['1234,5', ',', 1234.5], ['$ 1.500', ',', 1500], ['-10', ',', -10], ['(10,5)', ',', -10.5], ['1,234.56', '.', 1234.56], ['1.5', '.', 1.5], ['1234.56', ',', NaN], ['1,5', '.', NaN], ['12.34.567', ',', NaN], ['abc', ',', NaN], ['', ',', NaN], ['15%', ',', 15]];
  casos.forEach(([t, d, r]) => assert.ok(Object.is(n(t, d), r), t + ' → ' + n(t, d)));
  [['05/12/2026', 'DMA', '2026-12-05'], ['5-1-26', 'DMA', '2026-01-05'], ['12/31/2026 10:00', 'MDA', '2026-12-31'], ['2026-12-05T10:00:00', 'DMA', '2026-12-05'], ['20261205', 'DMA', '2026-12-05'], ['31/02/2026', 'DMA', null], ['ayer', 'DMA', null]]
    .forEach(([t, o, r]) => assert.equal(f(t, o), r, t));
});

test('3. alias y conversión de unidades; 4. impacto en stock, caja, cuenta y auditoría; 2. reimportar no duplica; anular el lote revierte todo', () => {
  const e = base();
  const d = e.pedido(A, 'Facturador X');
  let r = e.admin.ok('importacion.previsualizar', d);
  // Factura A y B con el mismo número son dos comprobantes. NC, fecha inexistente y el bulto sin vincular no entran.
  assert.deepEqual(cuenta(r), [2, 0, 3]);
  assert.match(porNumero(r, 'Nota de crédito B 0003-00000007').motivo, /nota de crédito/);
  assert.match(porNumero(r, 'Factura B 0003-00000103').motivo, /fecha inválida/);
  assert.deepEqual(r.pendientes.productos.map((p) => [p.codigo, p.unidad]), [['EXT-55', 'bulto']]);
  assert.deepEqual([e.t('Ventas').length, e.t('MovDinero').length, e.stock()], [0, 0, [100, 20, 50]], 'la vista previa no mueve nada');
  assert.deepEqual(e.t('Importaciones_Ventas').map((l) => [l.estado, l.importadas, l.con_error]), [['PREVISUALIZADA', 0, 3]]);

  e.admin.ok('importacion.vincular', { sistema: 'Facturador X', codigo: 'EXT-55', unidad: 'bulto', productoId: e.papa, factor: 12 });
  const alias = e.t('Alias_Productos_Externos')[0];
  assert.deepEqual([alias.empresa_id, alias.codigo_o_nombre_externo, alias.producto_id, alias.factor_conversion, alias.unidad_objetivo], [e.A, 'EXT-55', e.papa, 12, 'unidad']);
  r = e.admin.ok('importacion.previsualizar', d);
  assert.deepEqual(cuenta(r), [3, 0, 2]);
  assert.equal(e.t('Importaciones_Ventas').length, 1, 'revisar de nuevo no llena el historial');
  assert.deepEqual(r.comprobantes.flatMap((c) => c.lineas).filter((l) => l.via).map((l) => [l.via, l.cantidadBase, l.neto]), [['SKU', 2, 2201], ['CODIGO', 6, 5000], ['SKU', 1.5, 9000], ['ALIAS', 24, 9000], ['SKU', 1, 1100.5], ['SKU', 1, 1100.5]]);

  const aviso = e.admin.falla('importacion.aplicar', d);
  assert.deepEqual([aviso.codigo, aviso.detalle.map((a) => a.tipo)], ['REQUIERE_CONFIRMACION', ['IMPORTACION_PARCIAL']]);
  const lotesAntes = e.g.estado.lotes;
  const x = e.admin.ok('importacion.aplicar', { ...d, avisosAceptados: AVISOS });
  assert.equal(e.g.estado.lotes, lotesAntes + 1, 'todo en una sola escritura atómica');
  assert.deepEqual([x.importadas, x.omitidas, x.conError, x.total, x.desde, x.hasta], [3, 0, 2, 25201, 1, 3]);
  assert.deepEqual(e.stock(), [92, 18.5, 26]);
  assert.deepEqual([e.saldo('Efectivo'), e.saldo('Transferencia bancaria'), e.deuda(e.sur)], [7201, 9000, 9000]);
  const v = e.t('Ventas');
  assert.deepEqual(v.map((y) => [y.fecha, y.origen, y.comprobante_externo, y.sistema_origen, y.lote_importacion_id, y.estado_fiscal, y.total, y.pendiente || 0]), [
    ['2026-12-05', 'EXTERNO_CSV', 'Factura B 0003-00000101', 'Facturador X', x.loteId, 'NO_FISCAL', 7201, 0], ['2026-12-05', 'EXTERNO_CSV', 'Factura A 0003-00000101', 'Facturador X', x.loteId, 'NO_FISCAL', 9000, 0],
    ['2026-12-06', 'EXTERNO_CSV', 'Factura B 0003-00000102', 'Facturador X', x.loteId, 'NO_FISCAL', 9000, 9000]]);
  assert.ok(e.t('MovStock').filter((m) => m.refTipo === 'VENTA').every((m) => /^2026-12-0[56]$/.test(m.fecha)));
  const au = e.t('Auditoria').find((a) => a.accion === 'VENTAS_IMPORTADAS');
  assert.equal(JSON.parse(au.despues).lote_importacion_id, x.loteId);
  assert.equal(e.t('Importaciones_Ventas')[0].estado, 'PARCIAL');
  assert.equal(e.admin.ok('kpis.resumen', { desde: '2026-12-01', hasta: '2026-12-31' }).ventas.total, 25201);
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);

  // 2. El mismo archivo otra vez
  r = e.admin.ok('importacion.previsualizar', d);
  assert.deepEqual(cuenta(r), [0, 3, 2]);
  assert.match(porNumero(r, 'Factura B 0003-00000101').motivo, /Ya importada como venta N.º 1/);
  const y = e.admin.ok('importacion.aplicar', d);
  assert.deepEqual([y.importadas, y.omitidas], [0, 3]);
  assert.deepEqual([e.t('Ventas').length, e.stock(), e.saldo('Efectivo')], [3, [92, 18.5, 26], 7201]);
  // Aunque se quite el tipo del mapeo, sigue siendo el mismo comprobante
  const sinTipo = JSON.parse(JSON.stringify(d)); delete sinTipo.mapeo.columnas.tipo_comprobante; delete sinTipo.mapeo.columnas.punto_venta;
  assert.equal(porNumero(e.admin.ok('importacion.previsualizar', sinTipo), '00000102').estado, 'DUPLICADA');
  assert.ok(e.admin.ok('importacion.previsualizar', { ...d, sistema: 'Otro nombre' }).avisos.some((a) => a.tipo === 'ARCHIVO_REPETIDO'));

  const rep = e.admin.ok('importacion.reporte', { loteId: x.loteId });
  assert.deepEqual([rep.ventas.length, rep.omitidas.map((o) => o[2])], [3, ['ERROR', 'ERROR']]);
  assert.deepEqual(e.admin.ok('importacion.reporte', { loteId: y.loteId }).omitidas.map((o) => o[2]).sort(), ['DUPLICADA', 'DUPLICADA', 'DUPLICADA', 'ERROR', 'ERROR']);

  // Una venta anulada suelta no reaparece al reimportar
  e.admin.ok('ventas.anular', { id: v[1].ventaId, motivo: 'Devolución' });
  assert.deepEqual(cuenta(e.admin.ok('importacion.previsualizar', d)), [0, 3, 2]);

  // Anular el lote
  const err = e.admin.ok('importacion.anular', { id: x.loteId, motivo: 'Archivo equivocado' });
  assert.equal(err.ventas, 2, 'la que ya estaba anulada no se compensa dos veces');
  assert.deepEqual([e.stock(), e.saldo('Efectivo'), e.saldo('Transferencia bancaria'), e.deuda(e.sur)], [[100, 20, 50], 0, 0, 0]);
  assert.deepEqual([e.t('Ventas').length, e.t('Ventas').every((z) => z.estado === 'ANULADA')], [3, true]);
  assert.equal(e.t('Importaciones_Ventas').find((l) => l.lote_id === x.loteId).estado, 'ANULADA');
  assert.equal(JSON.parse(e.t('Auditoria').find((a) => a.accion === 'IMPORTACION_ANULADA').despues).lote_importacion_id, x.loteId);
  assert.equal(e.admin.falla('importacion.anular', { id: x.loteId, motivo: 'x' }).codigo, 'YA_ANULADO');
  assert.deepEqual(e.admin.ok('stock.verificar').diferencias, []);
  assert.deepEqual(cuenta(e.admin.ok('importacion.previsualizar', d)), [3, 0, 2], 'un lote anulado se puede volver a importar');
});

test('formato con punto decimal, títulos en la cuarta fila y renglones que continúan el pedido', () => {
  const e = base();
  const d = e.pedido(B, 'Tienda web');
  let r = e.admin.ok('importacion.previsualizar', d);
  assert.deepEqual(r.pendientes.medios.map((m) => m.texto), ['Tarjeta']);
  d.mapeo.medios = [{ texto: 'Tarjeta', medioId: 'credito' }];
  r = e.admin.ok('importacion.previsualizar', d);
  assert.deepEqual(r.comprobantes.map((c) => [c.numero, c.fecha, c.total, c.lineas.length, c.estado]), [['#1001', '2026-12-13', 4101.5, 2, 'NUEVA'], ['#1002', '2026-12-14', 1000, 1, 'NUEVA']]);
  e.admin.ok('importacion.aplicar', d);
  assert.deepEqual([e.saldo('Tarjeta de crédito'), e.saldo('Efectivo')], [4101.5, 1000]);
});

test('sin número de comprobante: filas iguales son ventas distintas, y reimportar tampoco duplica', () => {
  const e = base();
  const d = e.pedido(C, 'Planilla', { medioDefecto: 'efectivo' });
  assert.equal(e.admin.ok('importacion.previsualizar', d).pendientes.productos.length, 2, 'el nombre no alcanza: se propone y la persona confirma');
  assert.equal(e.admin.ok('importacion.previsualizar', d).pendientes.productos[0].sugerido, e.cola);
  [['Demo cola', e.cola], ['Demo papas', e.papa]].forEach(([codigo, productoId]) => e.admin.ok('importacion.vincular', { sistema: 'Planilla', codigo, unidad: null, productoId, factor: 1 }));
  assert.equal(e.admin.ok('importacion.aplicar', d).importadas, 3);
  assert.deepEqual(cuenta(e.admin.ok('importacion.previsualizar', d)), [0, 3, 0]);
  // Un archivo que se superpone suma solo lo nuevo
  const mas = { ...d, texto: C + '2026-12-12\tDemo papas\t1\t500\n' };
  assert.deepEqual(cuenta(e.admin.ok('importacion.previsualizar', mas)), [1, 3, 0]);
});

test('solo registrar: queda la venta y no se mueve nada, tampoco al anular', () => {
  const e = base();
  const d = { ...e.pedido(A, 'Facturador X'), soloRegistro: true };
  const x = e.admin.ok('importacion.aplicar', { ...d, avisosAceptados: AVISOS });
  assert.equal(x.importadas, 2);
  const nada = () => assert.deepEqual([e.stock(), e.t('MovDinero').length, e.t('MovCuentaCorriente').length, e.t('Pagos').length], [[100, 20, 50], 0, 0, 0]);
  nada();
  assert.equal(e.admin.ok('ventas.listar', { origen: 'EXTERNO_CSV' }).totales.total, 16201);
  e.admin.ok('ventas.anular', { id: e.t('Ventas')[0].ventaId, motivo: 'x' });
  nada();
  e.admin.ok('importacion.anular', { id: x.loteId, motivo: 'x' });
  nada();
});

test('avisos confirmables: stock negativo, límite de crédito, cliente nuevo a cuenta y caja negativa al anular', () => {
  const e = base();
  const texto = 'Fecha;Comprobante;SKU;Cantidad;Precio;Medio de pago;Cliente\n10/12/2026;1;COLA-1;150;10;cuenta corriente;Kiosco Sur\n11/12/2026;2;COLA-1;1;10;cuenta corriente;Cliente Nuevo\n12/12/2026;3;COLA-1;1;10;Efectivo;\n13/12/2026;4;COLA-1;1;10;cuenta corriente;';
  const cl = e.admin.ok('clientes.listar')[0];
  e.admin.ok('clientes.guardar', { ...cl, limiteCredito: 100 });
  const d = e.pedido(texto, 'S');
  const r = e.admin.ok('importacion.previsualizar', d);
  assert.deepEqual(r.pendientes.clientes.map((c) => c.texto), ['Cliente Nuevo']);
  assert.match(porNumero(r, '4').motivo, /no dice el cliente/);
  d.mapeo.clientes = [{ texto: 'Cliente Nuevo', clienteId: 'CREAR' }];
  assert.deepEqual(e.admin.falla('importacion.aplicar', d).detalle.map((a) => a.tipo), ['IMPORTACION_PARCIAL', 'STOCK_INSUFICIENTE', 'LIMITE_CREDITO']);
  const x = e.admin.ok('importacion.aplicar', { ...d, avisosAceptados: [...AVISOS, 'LIMITE_CREDITO'] });
  assert.equal(e.prod(e.cola).stock, -52);
  assert.equal(e.admin.ok('clientes.listar').find((c) => c.nombre === 'Cliente Nuevo').saldo, 10);
  e.admin.ok('gastos.registrar', { categoriaId: 'otros', concepto: 'x', importe: 10, medioId: 'efectivo' });
  assert.equal(e.admin.falla('importacion.anular', { id: x.loteId, motivo: 'x' }).detalle[0].tipo, 'SALDO_INSUFICIENTE');
  e.admin.ok('importacion.anular', { id: x.loteId, motivo: 'x', avisosAceptados: ['SALDO_INSUFICIENTE'] });
  assert.equal(e.saldo('Efectivo'), -10);
});

test('si la escritura falla no queda nada a medias; si la respuesta se pierde, reintentar no duplica', () => {
  const e = base();
  const d = { ...e.pedido(A, 'X'), avisosAceptados: AVISOS };
  e.g.estado.fallaAntes = 'corte';
  assert.equal(e.admin.falla('importacion.aplicar', d).codigo, 'ERROR_ESCRITURA');
  assert.deepEqual([e.t('Ventas').length, e.t('Importaciones_Ventas').length, e.stock()], [0, 0, [100, 20, 50]]);
  const op = require('crypto').randomUUID();
  const r = e.admin.ok('importacion.aplicar', d, op);
  assert.deepEqual(e.admin.ok('importacion.aplicar', d, op), r);
  assert.equal(e.t('Ventas').length, 2);
});

test('5. permisos en el servidor: el operador no importa ni toca lo fiscal sin autorización, y nadie cruza de empresa', () => {
  const e = base();
  const d = e.pedido(A, 'X');
  const escribe = { sistema: 'X', codigo: 'a', productoId: e.papa, factor: 1 };
  for (const [a, x] of [['leer', d], ['previsualizar', d], ['guardarMapeo', d], ['vincular', escribe], ['aplicar', d], ['lotes', {}], ['reporte', { loteId: 'x' }], ['anular', { id: 'x', motivo: 'x' }]]) assert.equal(e.oper.falla('importacion.' + a, x).codigo, 'SIN_PERMISO', a);
  assert.equal(e.oper.falla('fiscal.leer').codigo, 'SIN_PERMISO');
  assert.equal(e.oper.falla('fiscal.guardar', { modo_actual: 'IMPORTACION_CSV' }).codigo, 'SIN_PERMISO');
  assert.equal(e.t('Ventas').length, 0);
  const emp = e.admin.ok('usuarios.listar').filas.find((u) => u.email === 'emp@gmail.com');
  e.admin.ok('usuarios.guardar', { membresiaId: emp.membresiaId, nombre: 'E', rol: 'OPERADOR', permisos: [...emp.permisos, 'ventas.importar'] });
  const x = e.oper.ok('importacion.aplicar', { ...d, avisosAceptados: AVISOS });
  assert.equal(x.importadas, 2);
  assert.equal(e.oper.falla('importacion.anular', { id: x.loteId, motivo: 'x' }).codigo, 'SIN_PERMISO', 'anular exige además poder anular ventas');
  assert.equal(e.oper.falla('fiscal.guardar', { modo_actual: 'IMPORTACION_CSV' }).codigo, 'SIN_PERMISO', 'lo fiscal no se puede otorgar');
  assert.equal(e.adminB.falla('importacion.reporte', { loteId: x.loteId }).codigo, 'NO_ENCONTRADO');
  assert.equal(e.adminB.falla('importacion.anular', { id: x.loteId, motivo: 'x' }).codigo, 'NO_ENCONTRADO');
  assert.equal(cliente(e.g, null, e.A).falla('importacion.leer', d).codigo !== undefined, true);
});

test('fórmulas, comillas y límites del archivo', () => {
  const e = base();
  const L = (t) => e.g.sandbox.leerCsv_(t).filas.map((f) => [f.n, ...f.celdas]);
  const plano = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plano(L('sep=;\r\na;"b;""c"""\r\n\r\n1;"dos\nlíneas"')), [[2, 'a', 'b;"c"'], [4, '1', 'dos\nlíneas']]);
  const d = e.pedido('Fecha;Comprobante;SKU;Cantidad;Precio;Medio de pago;Cliente\n10/12/2026;=1+1;COLA-1;1;10;Efectivo;"=HYPERLINK(""x"")"', 'X');
  e.admin.ok('importacion.aplicar', d);
  assert.deepEqual([e.t('Ventas')[0].comprobante_externo, e.t('Ventas')[0].clienteNombre], ['=1+1', '=HYPERLINK("x")'], 'viaja como texto literal (stringValue)');
  const grande = (n) => 'Fecha;Comprobante;SKU;Cantidad;Precio;Medio de pago\n' + Array.from({ length: n }, (_, i) => `10/12/2026;${i + 10};COLA-1;1;10;Efectivo`).join('\n');
  assert.match(e.admin.falla('importacion.leer', { texto: grande(1001) }).mensaje, /máximo es 1000/);
  const t0 = process.hrtime.bigint();
  const g = e.admin.ok('importacion.aplicar', { ...e.pedido(grande(1000), 'X'), avisosAceptados: AVISOS });
  assert.equal(g.importadas, 1000);
  assert.equal(e.admin.ok('importacion.anular', { id: g.loteId, motivo: 'x' }).ventas, 1000);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e9 < 30);
  assert.equal(e.admin.falla('importacion.leer', { texto: 'hola' }).codigo, 'DATO_INVALIDO');
});

test('preparación fiscal: guarda datos previstos, no factura, y no acepta ventas de otros sistemas', () => {
  const e = base();
  assert.equal(e.admin.falla('fiscal.guardar', { modo_actual: 'API_ARCA_FUTURA' }).codigo, 'DATO_INVALIDO');
  assert.equal(e.admin.falla('fiscal.guardar', { modo_actual: 'SOLO_INTERNO', cuit_empresa: '20-11111111-1' }).codigo, 'DATO_INVALIDO');
  e.admin.ok('fiscal.guardar', { modo_actual: 'IMPORTACION_CSV', cuit_empresa: '20-11111111-2', punto_venta_previsto: 5, condicion_iva_prevista: 'MONOTRIBUTO' });
  assert.deepEqual([e.t('Config_Fiscal_Futura')[0].cuit_empresa, e.t('Config_Fiscal_Futura')[0].proveedor_api_fiscal], ['20111111112', null]);
  const v = e.oper.ok('ventas.confirmar', { canalId: 'mostrador', entrega: 'RETIRO', items: [{ productoId: e.papa, cantidad: 1 }], totalEsperado: 500, pagos: [{ medioId: 'efectivo', importe: 500 }] });
  e.admin.ok('importacion.aplicar', { ...e.pedido('Fecha;Comprobante;SKU;Cantidad;Precio;Medio de pago;CAE\n10/12/2026;1;COLA-1;1;10;Efectivo;12345678901234', 'X') });
  const [propia, externa] = e.t('Ventas');
  assert.deepEqual([propia.origen, propia.estado_fiscal, externa.estado_fiscal, externa.cae_o_comprobante_fiscal], ['RUNO', 'NO_FISCAL', 'FACTURADO', '12345678901234']);
  const F = vm.runInContext('FiscalAdapter', e.g.sandbox);
  const ctx = { empresaId: e.A, config: e.admin.ok('config.leer'), db: vm.runInContext('new Db("' + e.ssA + '", TABLAS_EMPRESA)', e.g.sandbox) };
  const c = F.prepararComprobante(ctx, v.ventaId);
  assert.deepEqual([c.listo, c.emisor.puntoVenta, c.total, c.faltantes.includes('cuit_empresa'), c.faltantes.includes('condicion_iva_receptor')], [false, 5, 500, false, true]);
  assert.throws(() => F.prepararComprobante(ctx, externa.ventaId), /otro sistema/);
  assert.throws(() => F.enviarAProveedorFiscal(c), /no está activada/);
  assert.equal(F.consultarEstado(ctx, v.ventaId).estado, 'NO_FISCAL');
  const fuente = fs.readFileSync(path.join(__dirname, '../src/server/fiscalAdapter.js'), 'utf8');
  assert.doesNotMatch(fuente, /https?:|UrlFetchApp|BEGIN CERTIFICATE/);
});
