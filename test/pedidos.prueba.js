/** Pedidos a proveedores en Chrome contra el simulador: ningún mensaje sale de verdad. Uso: node test/pedidos.prueba.js [carpeta de capturas] */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { e, servidor, cortarProxima } = require('../tools/servidor-local');
const salida = process.argv[2];

(async () => {
  for (const d of [{ nombre: 'Demo cola 2,25 l', marca: 'Demo', precio: 1000, presentaciones: [{ nombre: 'Pack x6', factor: 6, precio: 5500 }] }, { nombre: 'Demo yerba 500 g', marca: 'Demo', precio: 900 }]) e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d));
  for (const d of [{ nombre: 'Distribuidora Norte', email: 'ventas@norte.example', telefono: '351 15 123 4567' }, { nombre: 'Mayorista Sur', telefono: '11 2345-6789' }, { nombre: 'Sin datos' }]) e.admin.ok('proveedores.guardar', d);
  const yo = e.admin.ok('usuarios.listar').filas.find((u) => u.email === 'emp@gmail.com');
  e.admin.ok('usuarios.guardar', Object.assign({}, yo, { permisos: ['productos.ver', 'pedidos.crear'] }));
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + servidor.address().port + '/';
  const nav = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const errores = [];
  const abrir = async (como, tam) => {
    const p = await (await nav.newContext({ viewport: tam, locale: 'es-AR', deviceScaleFactor: 2 })).newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (x) => errores.push(como + ': ' + x));
    p.on('console', (m) => { if (m.type() === 'error' && !/502|404/.test(m.text())) errores.push(m.text()); });
    await p.goto(url + '?como=' + como); await p.waitForSelector('main h1');
    return p;
  };
  const foto = async (p, n) => { if (salida) { await p.waitForTimeout(150); await p.screenshot({ path: salida + '/' + n + '.png', fullPage: true }); } };
  const sinDesborde = async (p, n) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'desborde horizontal en ' + n);
  const t = () => e.g.tabla(e.ssA, 'Pedidos');

  // El dueño arma uno por correo y otro por WhatsApp
  const a = await abrir('admin', { width: 1280, height: 850 });
  const abrirPedido = async (quien) => { await a.click('.lateral button:text-is("Pedidos")'); await a.click('td:has-text("' + quien + '")'); await a.waitForSelector('dialog textarea'); };
  await a.click('.lateral button:text-is("Pedidos")'); await a.click('main >> button:text-is("Nuevo pedido")');
  await a.getByLabel('Distribuidora Norte', { exact: true }).check();
  await a.getByLabel('Mayorista Sur', { exact: true }).check();
  assert.ok(await a.getByLabel('Sin datos', { exact: true }).isDisabled());
  await a.click('.resultados button:has-text("Demo cola")'); await a.click('.resultados button:has-text("Demo yerba")');
  await a.getByLabel('Cantidad de Demo cola 2,25 l').fill('10'); await a.getByLabel('Unidad de Demo cola 2,25 l', { exact: true }).selectOption({ label: 'Pack x6' });
  await a.getByLabel('Retiro del pedido').selectOption('AVISAR');
  await a.click('button:text-is("Preparar pedido")'); await a.waitForSelector('text=Completá el día de retiro');
  await a.getByLabel('Día', { exact: true }).fill('2026-12-31');
  await foto(a, 'p1-nuevo'); await sinDesborde(a, 'pedido nuevo');
  await a.click('button:text-is("Preparar pedido")');
  await a.waitForSelector('td:has-text("Mayorista Sur")');
  assert.deepEqual([t().map((p) => p.estado), e.g.estado.correos.length], [['PENDIENTE', 'PENDIENTE'], 0]);

  // Correo: revisión, edición, confirmación explícita y corte de red
  await abrirPedido('Distribuidora Norte');
  assert.match(await a.locator('dialog textarea').inputValue(), /Pasaríamos a buscar el pedido el 31\/12\/2026\./);
  await foto(a, 'p2-correo');
  await a.click('dialog >> button:text-is("Editar")');
  await a.getByLabel('Cantidad de Demo yerba 500 g').fill('20');
  await a.click('button:text-is("Guardar cambios")');
  await a.waitForSelector('dialog textarea');
  assert.match(await a.locator('dialog textarea').inputValue(), /Demo yerba 500 g \(Demo\): 20 unidades/);
  await a.click('button:text-is("Confirmar y enviar correo")');
  await a.locator('dialog').last().locator('button:text-is("Volver")').click();
  assert.equal(e.g.estado.correos.length, 0, 'volver no envía');
  await a.click('button:text-is("Confirmar y enviar correo")');
  cortarProxima('despues');
  await a.locator('dialog').last().locator('button:text-is("Enviar")').click();
  await a.waitForSelector('text=Sin confirmar:'); await a.click('button:text-is("Reintentar")');
  await a.waitForSelector('td:has-text("Enviado")');
  assert.deepEqual([e.g.estado.correos.length, e.g.estado.correos[0].to], [1, 'ventas@norte.example']);

  // WhatsApp: el enlace aparece después de confirmar
  await abrirPedido('Mayorista Sur');
  assert.equal(await a.locator('dialog a').count(), 0);
  await a.click('button:text-is("Confirmar para WhatsApp")');
  const href = await a.locator('dialog a:text-is("Abrir WhatsApp")').getAttribute('href');
  assert.ok(href.startsWith('https://wa.me/5491123456789?text=Hola%2C%20Mayorista%20Sur'));
  await foto(a, 'p3-whatsapp');
  await a.click('button:text-is("Ya lo envié")');
  await a.waitForFunction(() => document.querySelectorAll('main td .marca.bien').length === 2);
  await foto(a, 'p4-lista');

  // El operador arma desde el celular y no puede confirmar; el dueño lo ve en Inicio
  const o = await abrir('operador', { width: 390, height: 800 });
  await o.click('text=Menú'); await o.click('.lateral button:text-is("Pedidos")'); await o.click('main >> button:text-is("Nuevo pedido")');
  await o.getByLabel('Distribuidora Norte', { exact: true }).check(); await o.click('.resultados button:has-text("Demo yerba")');
  await foto(o, 'p5-celular'); await sinDesborde(o, 'pedido en celular');
  await o.click('button:text-is("Preparar pedido")'); await o.waitForSelector('dialog >> text=Falta que el dueño lo confirme.');
  assert.equal(await o.locator('dialog button:has-text("Confirmar")').count(), 0);
  await sinDesborde(o, 'detalle en celular');
  await a.click('.lateral button:text-is("Inicio")'); await a.waitForSelector('text=Hay un pedido a proveedor sin terminar.');
  assert.equal(e.g.estado.correos.length, 1);
  assert.deepEqual(errores, []);
  await nav.close(); servidor.close();
  console.log('Pedidos en pantalla: correcto');
})().catch((x) => { console.error(x); process.exit(1); });
