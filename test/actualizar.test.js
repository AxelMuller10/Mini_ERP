/** Actualizar por CSV productos ya cargados (2.2.0). Datos inventados. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { escenario } = require('./simulador');

function base(filas) {
  const e = escenario();
  e.admin.ok('productos.importar', { filas: filas || [
    { nombre: 'Demo azúcar', marca: 'Uno', categoria: 'Almacén', precio: 900, revisar: 'Validar precio' },
    { nombre: 'Demo gaseosa 1,5 l / 1,75 l', marca: 'Dos', categoria: 'Bebidas', precio: 3000, presentacion: 'Pack x6', equivalencia: 6, precioPresentacion: 17000 },
    { nombre: 'Demo yerba', marca: 'Tres', categoria: 'Almacén' }] });
  e.cat = () => e.admin.ok('productos.catalogo').productos;
  e.p = (n) => e.cat().find((p) => p.nombre === n);
  e.revisar = (f) => e.admin.ok('productos.revisarImportacion', { filas: f, actualizar: true });
  /** Lo mismo que hace la pantalla: manda lo que tiene cambios, con la versión mostrada. */
  e.aplicar = (f) => {
    const r = e.revisar(f);
    assert.deepEqual(r.flatMap((x) => x.errores), []);
    return e.admin.ok('productos.importar', { actualizar: true, filas: r.filter((x) => !x.existente || x.cambios.length).map((x) => Object.assign({}, f[x.linea - 1], x.existente ? { version: x.version } : {})) });
  };
  return e;
}

test('actualizar: cambia solo lo informado, conserva las celdas vacías y no duplica', () => {
  const e = base();
  const antes = e.p('Demo azúcar');
  const filas = [{ nombre: 'demo azucar', marca: 'UNO', precio: 1100, revisar: '-' }, { nombre: 'Demo yerba', marca: 'Tres', precio: 2500 }, { nombre: 'Demo nuevo', marca: 'X', precio: 10 }, { nombre: 'Demo gaseosa 1,5 l / 1,75 l', marca: 'Dos', precio: 3000 }];
  const r = e.revisar(filas);
  assert.deepEqual(r[0].cambios, [{ campo: 'Precio', antes: 900, despues: 1100 }, { campo: 'A revisar', antes: 'Validar precio', despues: null }]);
  assert.deepEqual(r.map((x) => [x.existente, x.cambios.length]), [[true, 2], [true, 1], [false, 0], [true, 0]]);
  assert.equal(e.p('Demo azúcar').precio, 900, 'revisar no guarda');
  const x = e.aplicar(filas);
  assert.deepEqual([x.importados, x.actualizados, e.cat().length], [1, 2, 4]);
  const d = e.p('Demo azúcar');
  assert.deepEqual(Object.assign({}, d, { version: 0, modificadoEn: 0 }), Object.assign({}, antes, { precio: 1100, revisar: null, version: 0, modificadoEn: 0 }));
  assert.equal(e.g.tabla(e.ssA, 'Auditoria').filter((a) => a.accion === 'PRODUCTO_MODIFICADO').length, 2);
  assert.ok(e.revisar(filas).every((y) => y.existente && !y.cambios.length), 'repetir el archivo no cambia nada');
});

test('actualizar: renombra sin crear otro producto, conserva stock, y repetir el archivo no duplica', () => {
  const e = base();
  const id = e.p('Demo gaseosa 1,5 l / 1,75 l').productoId;
  e.admin.ok('stock.contar', { items: [{ productoId: id, contado: 12 }] });
  const filas = [{ nombre: 'Demo gaseosa 1,5 l / 1,75 l', marca: 'Dos', nuevoNombre: 'Demo gaseosa 1,5 l' }, { nombre: 'Demo gaseosa 1,75 l', marca: 'Dos', precio: 3300 }];
  e.aplicar(filas);
  const p = e.p('Demo gaseosa 1,5 l');
  assert.deepEqual([p.productoId, p.stock, p.precio, e.cat().length], [id, 12, 3000, 4]);
  assert.ok(e.revisar(filas).every((x) => x.existente && !x.cambios.length && !x.errores.length));
  const mal = e.revisar([{ nombre: 'Demo yerba', marca: 'Tres', nuevoNombre: 'Demo azúcar', nuevaMarca: 'Uno' }, { nombre: 'No existe', nuevoNombre: 'Otro' }, { nombre: 'Demo azúcar', marca: 'Uno' }, { nombre: 'Demo azúcar', marca: 'Uno', precio: 5 }]);
  assert.match(mal[0].errores[0], /otro producto/);
  assert.match(mal[1].errores[0], /renombrar/);
  assert.match(mal[3].errores[0], /repetido en el archivo/);
  assert.match(e.admin.ok('productos.revisarImportacion', { filas })[0].errores[0], /opción de actualizar/);
});

test('actualizar: presentaciones, código de barras, subcategoría y unidad con movimientos', () => {
  const e = base();
  const g = { nombre: 'Demo gaseosa 1,5 l / 1,75 l', marca: 'Dos' };
  const alm = e.admin.ok('productos.catalogo').categorias.find((c) => c.nombre === 'Almacén').categoriaId;
  const sub = e.admin.ok('categorias.guardar', { nombre: 'Yerbas', padreId: alm }).categoriaId;
  e.admin.ok('productos.guardar', Object.assign({}, e.p('Demo yerba'), { categoriaId: sub }));
  e.aplicar([Object.assign({ presentacion: 'pack X6', precioPresentacion: 18000, codigo: '7790001000019' }, g), { nombre: 'Demo yerba', marca: 'Tres', categoria: 'Almacén', presentacion: 'Bulto', equivalencia: 10, precioPresentacion: 9000 }]);
  const p = e.p(g.nombre);
  assert.deepEqual(p.presentaciones.map((x) => [x.nombre, x.factor, x.precio]), [['Pack x6', 6, 18000]]);
  assert.equal(p.codigos.length, 1);
  assert.deepEqual([e.p('Demo yerba').categoriaId, e.p('Demo yerba').presentaciones.length], [sub, 1]);
  assert.ok(!e.revisar([Object.assign({ codigo: '7790001000019' }, g)])[0].cambios.length);
  assert.match(e.revisar([{ nombre: 'Demo yerba', marca: 'Tres', codigo: '7790001000019' }])[0].errores[0], /Código de barras/);
  e.admin.ok('stock.contar', { items: [{ productoId: p.productoId, contado: 1 }] });
  assert.match(e.revisar([Object.assign({ unidad: 'kg' }, g)])[0].errores[0], /unidad base/);
});

test('actualizar: exige la revisión y rechaza todo si alguien cambió el producto en el medio', () => {
  const e = base();
  const f = { nombre: 'Demo azúcar', marca: 'Uno', precio: 1200 };
  assert.match(e.admin.falla('productos.importar', { actualizar: true, filas: [f] }).mensaje, /Revisá/);
  const v = e.revisar([f])[0].version;
  e.admin.ok('productos.guardar', Object.assign({}, e.p('Demo azúcar'), { precio: 1000 }));
  assert.equal(e.admin.falla('productos.importar', { actualizar: true, filas: [Object.assign({ version: v }, f), { nombre: 'Demo otro', precio: 1 }] }).codigo, 'DATO_INVALIDO');
  assert.deepEqual([e.p('Demo azúcar').precio, e.cat().length], [1000, 3]);
  assert.equal(e.oper.falla('productos.importar', { actualizar: true, filas: [f] }).codigo, 'SIN_PERMISO');
});

test('revisión: quien no ve costos no los recibe', () => {
  const e = base();
  const r = (permisos) => e.g.sandbox.sinCostos_({ puede: (p) => permisos.includes(p) }, [{ existente: true, producto: { precio: 900, costo: 612.5 } }])[0].producto.costo;
  assert.deepEqual([r(['productos.editar']), r(['costos.ver'])], [undefined, 612.5]);
});
