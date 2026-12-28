/** Prueba de punta a punta en Chrome contra el simulador. Uso: node test/interfaz.prueba.js [carpeta de capturas] [csv a importar] [logo] */
const assert = require('node:assert/strict');
const fs = require('fs');
const { chromium } = require('playwright');
const { e, servidor, cortarProxima, conDemora } = require('../tools/servidor-local');

const [, , salida, csv, logo] = process.argv;
(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + servidor.address().port + '/';
  const nav = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const errores = [];
  const abrir = async (como, tam) => {
    const ctx = await nav.newContext({ viewport: tam, locale: 'es-AR' });
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (x) => errores.push(como + ': ' + x));
    p.on('console', (m) => { if (m.type() === 'error' && !/502|404/.test(m.text())) errores.push(m.text()); });
    await p.goto(url + '?como=' + como);
    await p.waitForSelector('main h1');
    return p;
  };
  const foto = async (p, n) => { if (salida) { await p.waitForTimeout(150); await p.screenshot({ path: salida + '/' + n + '.png' }); } };
  const menu = async (p, t) => { if (await p.locator('.barra').isVisible()) await p.click('.barra button'); await p.click(`.lateral button:text-is("${t}")`); };
  const sinDesborde = async (p, n) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'desborde horizontal en ' + n);
  const ventas = () => e.g.tabla(e.ssA, 'Ventas');

  const a = await abrir('admin', { width: 1280, height: 850 });
  if (logo) {
    await menu(a, 'Configuración');
    await a.setInputFiles('input[type=file]', logo);
    await a.waitForSelector('img[alt="Logo actual"]');
    await a.fill('input[type=color] >> nth=0', '#0c56b5');
    await a.locator('section', { hasText: 'Identidad visual' }).getByText('Guardar').click();
    await a.waitForSelector('.identidad img');
    await foto(a, '00-configuracion');
  }
  // Importar desde la pantalla
  await menu(a, 'Productos');
  await a.click('text=Importar');
  await a.fill('textarea', csv ? fs.readFileSync(csv, 'utf8') : 'Nombre;Marca;Categoría;Precio;Presentación;Equivalencia\nDemo cola;Demo;Bebidas;1.000,50;Pack x6;6\nDemo agua;Demo;Bebidas;500;;');
  await a.click('text=Revisar');
  await a.waitForSelector('text=/Revisión: \\d+ listos, 0 con errores/');
  await foto(a, '01-importar');
  await a.click('text=/^Importar \\d+ productos/');
  await a.waitForSelector('main h1:text-is("Productos")');
  if (!csv) {
    // Producto y recuento por pantalla
    await a.click('text=Nuevo producto');
    await a.getByLabel('Nombre *').first().fill('Demo queso');
    await a.getByLabel('Unidad base de stock').selectOption('kg');
    await a.getByLabel('Precio por unidad base').fill('6.550');
    await a.getByLabel('Costo por unidad base').fill('4000');
    await a.click('dialog >> text=Guardar');
    await a.waitForSelector('td:has-text("Demo queso")');
  }
  await a.click('text=Recuento');
  const cajas = a.locator('td input');
  await cajas.first().waitFor();
  await cajas.nth(0).fill('24'); await cajas.nth(1).fill('10,5');
  await foto(a, '02-recuento');
  await a.click('text=Guardar recuento');
  await a.waitForSelector('main h1:text-is("Productos")');
  assert.equal(e.g.tabla(e.ssA, 'MovStock').length, 2);
  await foto(a, '03-productos'); await sinDesborde(a, 'productos');

  // Cliente con límite
  await menu(a, 'Clientes');
  await a.click('text=Nuevo cliente');
  await a.getByLabel('Nombre o razón social').fill('Kiosco demo <b>x</b>');
  await a.getByLabel('Límite de crédito').fill('1000');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("<b>x</b>")');

  // Venta en celular como operador, con aviso de límite y doble clic
  const o = await abrir('operador', { width: 390, height: 844 });
  await foto(o, '10-inicio-celular'); await sinDesborde(o, 'inicio celular');
  await menu(o, 'Nueva venta');
  await o.waitForSelector('.resultados button');
  await o.locator('.resultados button:not(:disabled)').first().click();
  await o.click('button[aria-label=Sumar]');
  await o.locator('label:has(> span:text-is("Cliente")) select').selectOption({ index: 1 });
  await o.click('text=Dejar todo a cuenta');
  await foto(o, '11-venta-celular'); await sinDesborde(o, 'venta celular');
  conDemora(300);
  await o.locator('text=Confirmar venta').dblclick();
  await o.waitForSelector('dialog >> text=límite de crédito');
  await foto(o, '12-aviso-credito');
  await o.click('text=Confirmar igual');
  await o.waitForSelector('dialog >> text=NO VÁLIDO COMO FACTURA');
  conDemora(0);
  assert.equal(ventas().length, 1);
  await foto(o, '13-comprobante-celular');
  assert.equal(await o.locator('.lateral button:text-is("Retiros de socios")').count(), 0);
  await o.click('dialog .cerrar');

  // Corte de red después de grabar: queda pendiente, sobrevive a la recarga y al reintentar no duplica
  await a.bringToFront();
  await menu(a, 'Nueva venta');
  await a.waitForSelector('.resultados button');
  await a.locator('.resultados button:not(:disabled)').nth(1).click();
  await a.locator('.descuento select').selectOption('PORCENTAJE');
  await a.locator('.descuento input').fill('7,5');
  await a.click('summary');
  await a.getByLabel('Descuento global').fill('3');
  await a.click('text=Agregar otro medio');
  const total = ventas().length;
  await foto(a, '04-venta');
  cortarProxima('despues');
  await a.click('text=Confirmar venta');
  await a.waitForSelector('text=Sin confirmar:');
  await foto(a, '05-sin-confirmar');
  assert.equal(ventas().length, total + 1);
  await a.reload();
  await a.waitForSelector('text=Sin confirmar:');
  await a.click('button:text-is("Reintentar")');
  await a.waitForSelector('text=Confirmado:');
  assert.equal(ventas().length, total + 1, 'no se duplicó');
  assert.equal(await a.locator('text=Sin confirmar:').count(), 0);

  // Promoción y combo creados por pantalla y vendidos
  await menu(a, 'Productos');
  await a.click('text=Promociones');
  await a.click('text=Nueva: segunda unidad');
  await a.getByLabel('Nombre').fill('Segunda al 50');
  await a.getByLabel('Descuento en la segunda').fill('50');
  // Un producto con precio, y no uno homónimo de otra marca
  const prod = e.g.tabla(e.ssA, 'Productos').find((p) => p.estado === 'ACTIVO' && p.precio !== '' && p.precio !== null);
  await a.locator('dialog select').first().selectOption(prod.productoId + '|');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("Segunda al 50")');
  await a.click('text=Nueva: combo');
  await a.getByLabel('Nombre').fill('Combo demo');
  await a.getByLabel('Precio del combo').fill('100');
  await a.locator('dialog .linea select').nth(1).selectOption({ index: 1 });
  await foto(a, '05b-combo');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("Combo demo")');
  await foto(a, '05c-promociones');
  await menu(a, 'Nueva venta');
  await a.waitForSelector('.resultados button');
  await a.locator('.resultados button', { hasText: 'Combo demo' }).click();
  await a.fill('input[type=search]', [prod.nombre, prod.marca].filter(Boolean).join(' '));
  await a.locator('.resultados button:not(:disabled)', { hasText: prod.nombre }).first().click();
  await a.locator('button[aria-label=Sumar]').last().click();
  await a.waitForSelector('.linea >> text=/Segunda al 50: ahorra/');
  await foto(a, '05d-venta-promo');
  await a.click('text=Confirmar venta');
  await a.waitForSelector('text=/Revisá antes|NO VÁLIDO/');
  if (await a.locator('text=Confirmar igual').count()) await a.click('text=Confirmar igual');
  await a.waitForSelector('dialog >> text=NO VÁLIDO COMO FACTURA');
  assert.ok(e.g.tabla(e.ssA, 'VentasDetalle').some((d) => d.descuentoTipo === 'COMBO') && e.g.tabla(e.ssA, 'VentasDetalle').some((d) => d.descuentoTipo === 'PROMOCION'));
  await a.click('dialog .cerrar');

  // Precio especial, pase y arqueo
  await menu(a, 'Clientes');
  await a.click('td:has-text("Kiosco demo")');
  await a.click('text=Precios especiales');
  await a.click('dialog >> text=Agregar');
  await a.getByLabel('Precio especial', { exact: false }).last().fill('10');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('dialog td:has-text("$ 10,00")');
  await a.click('dialog >> text=Volver');
  await a.click('dialog .cerrar');
  await menu(a, 'Caja');
  await a.click('text=Mover dinero');
  await a.getByLabel('Operación').selectOption('SALDO_INICIAL');
  await a.getByLabel('Importe').fill('10.000');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("Saldo inicial")');
  await a.click('text=Hacer arqueo');
  await a.getByLabel('Saldo real de Efectivo').fill('9.000');
  await foto(a, '05e-arqueo');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('text=Guardado.');
  await a.click('button:text-is("Arqueos")');
  await a.waitForSelector('td:has-text("$ 9.000,00")');
  assert.equal(e.g.tabla(e.ssA, 'Arqueos').length, 1);

  // Cobro parcial, gasto, retiro
  await menu(a, 'Clientes');
  await a.click('td:has-text("Kiosco demo")');
  await a.click('text=Registrar cobro');
  await a.getByLabel('Importe', { exact: false }).first().fill('300');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('dialog >> text=/Cobro N\\.º 1/');
  await foto(a, '06-cuenta');
  await a.click('dialog .cerrar');
  await menu(a, 'Gastos');
  await a.click('text=Registrar gasto');
  await a.getByLabel('Concepto').fill('Nafta demo'); await a.getByLabel('Importe').fill('1.500,50');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("1.500,50")');
  await menu(a, 'Retiros de socios');
  await a.click('text=Registrar retiro');
  await a.getByLabel('Importe').fill('2000');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("Efectivo")');
  await foto(a, '07-retiros');

  // Anulación desde el historial
  await menu(a, 'Ventas');
  await a.locator('tbody tr').first().click();
  await a.click('text=Anular venta');
  await a.getByLabel('Motivo').fill('Prueba');
  await a.click('dialog footer >> text=Anular');
  await a.waitForSelector('.marca:has-text("Anulada")');

  for (const v of ['Caja', 'Usuarios', 'Configuración', 'Auditoría', 'Inicio']) {
    await menu(a, v);
    await a.waitForSelector(`main h1`); await a.waitForSelector('.cargando', { state: 'detached' });
    await foto(a, '08-' + v); await sinDesborde(a, v);
    assert.equal(await a.locator('.aviso.mal').count(), 0, v);
  }
  await menu(a, 'Usuarios');
  await a.click('td:has-text("Empleado")');
  await foto(a, '09-permisos');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('text=Guardado.');
  await a.setViewportSize({ width: 390, height: 844 });
  for (const v of ['Productos', 'Clientes', 'Caja', 'Retiros de socios', 'Ventas', 'Auditoría']) {
    await menu(a, v); await a.waitForSelector('.cargando', { state: 'detached' }); await foto(a, '20-' + v); await sinDesborde(a, v + ' celular');
  }
  // Salir y pantalla de ingreso real
  await a.click('.barra button'); await a.click('.lateral >> text=Salir');
  await a.waitForSelector('a:has-text("Ingresar con Google")');
  assert.match(await a.getAttribute('a.boton', 'href'), /^https:\/\/accounts\.google\.com\/.*state=/);
  await foto(a, '21-ingreso');
  assert.deepEqual(errores, []);
  await nav.close(); servidor.close();
  console.log('Interfaz: correcto');
})().catch((x) => { console.error(x); process.exit(1); });
