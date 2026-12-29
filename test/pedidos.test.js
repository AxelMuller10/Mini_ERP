/** Pedidos a proveedores (2.3.0). Datos inventados: ningún correo sale de verdad. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { escenario } = require('./simulador');

function base() {
  const e = escenario();
  const prod = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d)).productoId;
  e.cola = prod({ nombre: 'Demo cola', marca: 'Uno', presentaciones: [{ nombre: 'Pack x6', factor: 6 }] });
  e.queso = prod({ nombre: 'Demo queso', unidadBase: 'kg' });
  e.pack = e.admin.ok('productos.catalogo').productos.find((p) => p.productoId === e.cola).presentaciones[0].presentacionId;
  const prv = (d) => e.admin.ok('proveedores.guardar', d).proveedorId;
  e.norte = prv({ nombre: 'Norte', email: 'ventas@norte.example', telefono: '0351 15-123-4567' });
  e.sur = prv({ nombre: 'Sur', telefono: '+54 9 11 2345 6789' });
  e.nada = prv({ nombre: 'Nada', telefono: '15 123456' });
  e.datos = (destinos, x) => Object.assign({ destinos, items: [{ productoId: e.cola, presentacionId: e.pack, cantidad: 10 }, { productoId: e.queso, cantidad: 2.5 }, { productoId: e.cola, cantidad: 1 }] }, x);
  e.crear = (destinos, x) => e.admin.ok('pedidos.guardar', e.datos(destinos, x)).pedidos.map((p) => p.pedidoId);
  e.ver = (pedidoId, quien = e.admin) => quien.ok('pedidos.detalle', { pedidoId });
  e.pedido = (r, x) => Object.assign({ pedidoId: r.pedido.pedidoId, version: r.pedido.version, destino: r.envio.destino, mensaje: r.envio.mensaje }, x);
  e.correo = () => e.crear([{ proveedorId: e.norte, canal: 'EMAIL' }])[0];
  e.t = (n) => e.g.tabla(e.ssA, n);
  return e;
}

test('pedidos: uno por proveedor y canal, con introducción, productos, retiro y cierre; preparar no envía nada', () => {
  const e = base();
  const antes = [e.t('Stock').length, e.t('MovProveedores').length, e.t('MovDinero').length];
  const [a, b] = e.crear([{ proveedorId: e.norte, canal: 'EMAIL' }, { proveedorId: e.sur, canal: 'WHATSAPP' }], { retiro: '¿Qué día podríamos pasar?' });
  const ra = e.ver(a), rb = e.ver(b);
  assert.equal(ra.envio.mensaje, "Hola, Norte. Les escribimos de Los Miller's para hacerles este pedido:\n\n- Demo cola (Uno): 10 × Pack x6\n- Demo queso: 2,5 kg\n- Demo cola (Uno): 1 unidad\n\n¿Qué día podríamos pasar?\n\nMuchas gracias.\nLos Miller's");
  assert.ok(rb.envio.mensaje.startsWith('Hola, Sur.') && !rb.envio.mensaje.includes('Norte'));
  assert.deepEqual([ra.envio.destino, rb.envio.destino, ra.pedido.estado, rb.enlace], ['ventas@norte.example', '5491123456789', 'PENDIENTE', undefined]);
  assert.equal(e.g.estado.correos.length, 0);
  assert.ok(!e.ver(e.correo()).envio.mensaje.includes('pasar'), 'sin retiro no se menciona');
  assert.deepEqual([e.t('Stock').length, e.t('MovProveedores').length, e.t('MovDinero').length], antes);
  assert.equal(e.admin.ok('inicio.resumen').pedidosAbiertos, 3);
});

test('pedidos: el correo sale una sola vez, solo al confirmar, y con el texto que se vio', () => {
  const e = base();
  const id = e.correo();
  const datos = e.pedido(e.ver(id));
  const op = crypto.randomUUID();
  assert.equal(e.admin.falla('pedidos.confirmar', Object.assign({}, datos, { mensaje: 'otro' })).codigo, 'CONFLICTO');
  assert.equal(e.admin.falla('pedidos.confirmar', Object.assign({}, datos, { destino: 'espia@mal.example' })).codigo, 'CONFLICTO');
  assert.equal(e.g.estado.correos.length, 0);
  assert.equal(e.admin.ok('pedidos.confirmar', datos, op).estado, 'ENVIADO');
  assert.equal(e.admin.ok('pedidos.confirmar', datos, op).estado, 'ENVIADO');
  assert.equal(e.admin.falla('pedidos.confirmar', datos).codigo, 'CONFLICTO');
  assert.ok(e.admin.falla('pedidos.confirmar', e.pedido(e.ver(id))));
  assert.deepEqual(JSON.parse(JSON.stringify(e.g.estado.correos)), [{ to: 'ventas@norte.example', subject: "Pedido N.º 1 de Los Miller's", body: datos.mensaje, name: "Los Miller's" }]);
  assert.deepEqual(e.t('Auditoria').filter((a) => a.entidad === 'Pedido').map((a) => a.accion), ['PEDIDO_CREADO', 'PEDIDO_CONFIRMADO', 'PEDIDO_ENVIADO']);
  const p = e.t('Pedidos')[0];
  assert.deepEqual([p.estado, p.confirmadoPorNombre, p.mensaje], ['ENVIADO', 'Ana', datos.mensaje]);
  e.admin.ok('config.guardar', { empresa: { nombreComercial: 'Nueva', email: 'compras@nueva.example' } });
  assert.equal(e.ver(id).envio.mensaje, datos.mensaje, 'lo enviado no cambia después');
  e.admin.ok('pedidos.confirmar', e.pedido(e.ver(e.correo())));
  assert.deepEqual([e.g.estado.correos[1].replyTo, e.g.estado.correos[1].name], ['compras@nueva.example', 'Nueva']);
});

test('pedidos: si se corta después de enviar no se reenvía solo; el dueño decide', () => {
  const e = base();
  const id = e.correo();
  const datos = e.pedido(e.ver(id));
  const op = crypto.randomUUID();
  // La constancia se graba, el correo sale y falla la escritura final.
  const enviar = e.g.sandbox.MailApp.sendEmail;
  e.g.sandbox.MailApp.sendEmail = (m) => { enviar(m); e.g.estado.fallaAntes = 'corte'; };
  assert.ok(e.admin.falla('pedidos.confirmar', datos, op));
  e.g.sandbox.MailApp.sendEmail = enviar;
  assert.deepEqual([e.g.estado.correos.length, e.t('Pedidos')[0].estado], [1, 'ENVIANDO']);
  assert.ok(e.admin.falla('pedidos.confirmar', datos, op), 'reintentar la misma operación no reenvía');
  const r = e.ver(id);
  assert.equal(e.admin.falla('pedidos.confirmar', e.pedido(r)).codigo, 'ENVIO_INCIERTO');
  assert.equal(e.g.estado.correos.length, 1);
  assert.equal(e.admin.ok('pedidos.marcarEnviado', e.pedido(r)).estado, 'ENVIADO');
  assert.equal(e.g.estado.correos.length, 1);
});

test('pedidos: si no se puede anotar antes, no se envía; un rechazo de Google se puede corregir y repetir; sin cupo avisa', () => {
  const e = base();
  const id = e.correo();
  e.g.estado.fallaAntes = 'corte';
  assert.ok(e.admin.falla('pedidos.confirmar', e.pedido(e.ver(id))));
  assert.deepEqual([e.g.estado.correos.length, e.t('Pedidos')[0].estado], [0, 'PENDIENTE']);
  e.g.estado.fallaCorreo = 'Invalid email';
  const x = e.admin.ok('pedidos.confirmar', e.pedido(e.ver(id)));
  assert.equal(x.estado, 'ERROR');
  assert.ok(!/Invalid/.test(x.error));
  e.g.estado.cupo = 0;
  assert.match(e.admin.falla('pedidos.confirmar', e.pedido(e.ver(id))).mensaje, /cupo/);
  assert.equal(e.ver(id).pedido.estado, 'ERROR');
  e.g.estado.cupo = 5;
  assert.equal(e.admin.ok('pedidos.confirmar', e.pedido(e.ver(id))).estado, 'ENVIADO');
  assert.equal(e.g.estado.correos.length, 1);
});

test('pedidos: WhatsApp da el enlace recién al confirmar y queda enviado cuando la persona lo marca', () => {
  const e = base();
  const [id] = e.crear([{ proveedorId: e.norte, canal: 'WHATSAPP' }], { retiro: 'Vamos el 100% & seguro #1' });
  const r = e.admin.ok('pedidos.confirmar', e.pedido(e.ver(id)));
  const u = new URL(r.enlace);
  assert.deepEqual([r.estado, u.origin + u.pathname, u.searchParams.get('text')], ['CONFIRMADO', 'https://wa.me/5493511234567', e.ver(id).envio.mensaje]);
  assert.equal(e.g.estado.correos.length, 0);
  assert.ok(e.admin.falla('pedidos.guardar', e.datos([{ proveedorId: e.sur, canal: 'WHATSAPP' }], { pedidoId: id, version: 2 })), 'confirmado no se edita');
  assert.equal(e.ver(id).enlace, r.enlace);
  e.admin.ok('pedidos.marcarEnviado', e.pedido(e.ver(id)));
  assert.equal(e.t('Pedidos')[0].estado, 'ENVIADO');
  assert.equal(e.ver(id).enlace, undefined);
});

test('pedidos: el operador arma, pero no confirma ni con permiso agregado; otra empresa no los ve', () => {
  const e = base();
  assert.equal(e.oper.falla('pedidos.guardar', e.datos([{ proveedorId: e.norte, canal: 'EMAIL' }])).codigo, 'SIN_PERMISO');
  const yo = e.admin.ok('usuarios.listar').filas.find((u) => u.email === 'emp@gmail.com');
  assert.ok(e.admin.falla('usuarios.guardar', Object.assign({}, yo, { permisos: ['productos.ver', 'pedidos.crear', 'pedidos.confirmar'] })));
  e.admin.ok('usuarios.guardar', Object.assign({}, yo, { permisos: ['productos.ver', 'pedidos.crear'] }));
  const id = e.oper.ok('pedidos.guardar', e.datos([{ proveedorId: e.norte, canal: 'EMAIL' }, { proveedorId: e.sur, canal: 'WHATSAPP' }])).pedidos;
  const r = e.ver(id[0].pedidoId, e.oper);
  for (const accion of ['pedidos.confirmar', 'pedidos.marcarEnviado']) assert.equal(e.oper.falla(accion, e.pedido(r)).codigo, 'SIN_PERMISO');
  assert.equal(e.g.estado.correos.length, 0);
  assert.ok(!JSON.stringify(e.oper.ok('pedidos.preparar')).includes('saldo'));
  assert.equal(e.adminB.falla('pedidos.detalle', { pedidoId: id[0].pedidoId }).codigo, 'NO_ENCONTRADO');
  assert.equal(e.adminB.falla('pedidos.confirmar', e.pedido(r)).codigo, 'NO_ENCONTRADO');
  e.admin.ok('pedidos.confirmar', e.pedido(e.ver(id[1].pedidoId)));
  assert.equal(e.ver(id[1].pedidoId, e.oper).enlace, undefined);
  assert.equal(e.oper.falla('pedidos.descartar', e.pedido(e.ver(id[1].pedidoId))).codigo, 'SIN_PERMISO');
  e.oper.ok('pedidos.descartar', e.pedido(r));
  assert.ok(e.admin.falla('pedidos.confirmar', e.pedido(e.ver(id[0].pedidoId))));
  assert.equal(e.g.estado.correos.length, 0);
});

test('pedidos: se corrige antes de confirmar; faltantes y repetidos se rechazan', () => {
  const e = base();
  const id = e.correo();
  const v1 = e.pedido(e.ver(id));
  e.admin.ok('pedidos.guardar', { pedidoId: id, version: 1, destinos: [{ proveedorId: e.sur, canal: 'WHATSAPP' }], items: [{ productoId: e.queso, cantidad: 3 }] });
  const r = e.ver(id);
  assert.deepEqual([r.pedido.numero, r.pedido.proveedorNombre, r.lineas.length, e.t('PedidosDetalle').length], [1, 'Sur', 1, 4]);
  assert.equal(e.admin.falla('pedidos.confirmar', v1).codigo, 'CONFLICTO');
  const mal = (destinos, x) => e.admin.falla('pedidos.guardar', e.datos(destinos, x)).mensaje;
  assert.match(mal([{ proveedorId: e.sur, canal: 'EMAIL' }]), /no tiene correo/);
  assert.match(mal([{ proveedorId: e.nada, canal: 'WHATSAPP' }]), /característica/);
  assert.match(mal([]), /proveedor/);
  assert.match(mal([{ proveedorId: e.sur, canal: 'WHATSAPP' }, { proveedorId: e.sur, canal: 'WHATSAPP' }]), /repetido/);
  assert.match(mal([{ proveedorId: e.sur, canal: 'WHATSAPP' }], { items: [] }), /producto/);
  assert.match(mal([{ proveedorId: e.sur, canal: 'WHATSAPP' }], { items: [{ productoId: e.queso, cantidad: 0 }] }), /mayor/);
  assert.equal(e.t('Pedidos').length, 1);
});

test('pedidos: teléfonos argentinos a formato de WhatsApp', () => {
  const f = escenario().g.sandbox.telefonoWhatsapp_;
  for (const [t, r] of [['351 123-4567', '5493511234567'], ['0351 15 123 4567', '5493511234567'], ['(03484) 15-123456', '5493484123456'], ['11 15 2345-6789', '5491123456789'], ['+54 9 351 1234567', '5493511234567'], ['+54 351 1234567', '5493511234567'],
    ['5493511234567', '5493511234567'], ['0054 9 351 1234567', '5493511234567'], ['+598 99 123 456', '59899123456'], ['123-4567', null], ['15 1234567', null], ['351 1234567 / 351 7654321', null], ['', null], [null, null]]) assert.equal(f(t), r, String(t));
});
