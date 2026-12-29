/** Proveedor por producto y reposición en Chrome contra el simulador. Uso: node test/reposicion.prueba.js [carpeta de capturas] */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { e, servidor } = require('../tools/servidor-local');
const salida = process.argv[2];

(async () => {
  const prod = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad', precio: 1000 }, d)).productoId;
  const cola = prod({ nombre: 'Demo cola 2,25 l', marca: 'Demo', presentaciones: [{ nombre: 'Pack x6', factor: 6 }] });
  const yerba = prod({ nombre: 'Demo yerba 500 g', marca: 'Demo' });
  prod({ nombre: 'Otra galletita', marca: 'Otra' });
  for (const d of [{ nombre: 'Distribuidora Norte', email: 'ventas@norte.example' }, { nombre: 'Mayorista Sur', telefono: '11 2345-6789' }]) e.admin.ok('proveedores.guardar', d);
  const hoja = e.g.planillas.get(e.ssA).getSheetByName('Ventas');
  const hoy = e.g.sandbox.Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires');
  [18, 25, 20, 27, 24, 30, 26, 33, 29, 35].forEach((n, i) => {
    const v = e.admin.ok('ventas.confirmar', { canalId: 'mostrador', entrega: 'RETIRO', items: [{ productoId: cola, cantidad: n }], totalEsperado: n * 1000, pagos: [{ medioId: 'efectivo', importe: n * 1000 }], avisosAceptados: ['STOCK_INSUFICIENTE'] });
    hoja.datos.find((f) => f[0] === v.ventaId)[hoja.datos[0].indexOf('fecha')] = e.g.sandbox.sumarDias_(hoy, -7 * (10 - i));
  });
  e.g.limpiarCache();
  e.admin.ok('stock.contar', { motivo: 'x', items: [{ productoId: cola, contado: 20 }, { productoId: yerba, contado: 3 }] });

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
  const foto = async (p, n) => { assert.ok(!/\b(null|undefined|NaN)\b/.test(await p.innerText('main')), n + ': texto roto'); if (salida) { await p.evaluate(() => window.scrollTo(0, 0)); await p.screenshot({ path: salida + '/' + n + '.png', fullPage: true }); } };
  const menu = (p, t) => p.click('.lateral >> button:text-is("' + t + '")');
  const a = await abrir('admin', { width: 1280, height: 850 });

  // Ficha: solo stock mínimo y proveedor
  await menu(a, 'Productos'); await a.click('tr:has-text("Demo yerba")'); await a.click('dialog >> button:text-is("Editar")');
  assert.equal(await a.locator('dialog').getByText(/Stock de seguridad|Punto de reposición|Stock objetivo/).count(), 0);
  await a.locator('dialog').getByLabel('Stock mínimo').fill('5');
  await foto(a, 'r1-ficha');
  await a.click('dialog >> button:text-is("Guardar")'); await a.waitForSelector('text=Guardado.');

  // Asignación de a varios, por marca
  await a.click('main >> button:text-is("Proveedores")');
  await a.locator('main').locator('label.campo:has(> span:text-is("Marca")) select').selectOption('Demo');
  await a.getByText('Marcar los 2 que se ven').click();
  await a.getByLabel('Proveedor a asignar').selectOption({ label: 'Distribuidora Norte' });
  await foto(a, 'r2-asignar');
  await a.click('main >> button:text-is("Asignar")'); await a.waitForSelector('text=Se actualizaron 2 productos.');
  await a.waitForFunction(() => document.querySelectorAll('main tbody tr').length === 1);

  // La ficha explica de dónde sale el número
  await menu(a, 'Productos'); await a.click('tr:has-text("Demo cola")');
  await a.waitForSelector('text=/por día hábil en promedio, en suba, según 10 semanas/'); await foto(a, 'r3-explicacion');
  await a.keyboard.press('Escape');

  // Stock mínimo: la prueba usa el mismo cálculo que el servidor
  await menu(a, 'Inventarios'); await a.click('main >> button:text-is("Alertas")');
  const punto = e.admin.ok('productos.catalogo').productos.find((p) => p.productoId === cola).repo.punto;
  await a.getByLabel('Stock mínimo de Demo cola 2,25 l').fill('0');
  await a.waitForSelector('section:has(h2:text-is("Prueba")) >> tr:has-text("Demo cola") >> td:text-is("' + punto + '")');
  await foto(a, 'r4-minimos');

  // Pedido armado con lo que falta
  await menu(a, 'Pedidos'); await a.click('main >> button:text-is("Reponer")');
  const cant = a.getByLabel('Cantidad de Demo cola 2,25 l'), unidad = a.getByLabel('Unidad de Demo cola 2,25 l', { exact: true });
  const falta = e.admin.ok('pedidos.sugerir').proveedores[0].items.find((i) => i.productoId === cola).falta;
  assert.equal(await cant.inputValue(), String(Math.ceil(falta / 6)));
  await unidad.selectOption(''); assert.equal(await cant.inputValue(), String(falta));
  await unidad.selectOption({ label: 'Pack x6' });
  await a.getByLabel('Retiro del pedido').selectOption('CONSULTAR');
  await foto(a, 'r5-reponer');
  await a.click('button:text-is("Preparar 1 pedido")'); await a.waitForSelector('text=Todavía no se envió nada');
  assert.equal(e.g.estado.correos.length, 0);
  const l = e.g.tabla(e.ssA, 'PedidosDetalle');
  assert.deepEqual(l.map((x) => [x.productoNombre, x.cantidad]), [['Demo cola 2,25 l', Math.ceil(falta / 6)], ['Demo yerba 500 g', 7]]);
  await a.click('main >> button:text-is("Reponer")'); await a.waitForSelector('text=No hay productos para reponer.');

  // Configuración
  await menu(a, 'Configuración');
  const s = a.locator('section', { has: a.locator('h2', { hasText: 'Reposición automática' }) });
  await s.getByLabel(/^Cada pedido alcanza para/).fill('20'); await s.getByLabel('Colchón ante imprevistos').selectOption('98');
  await s.getByRole('button', { name: 'Guardar' }).click(); await a.waitForSelector('text=Configuración guardada.');
  assert.deepEqual(JSON.parse(JSON.stringify(e.admin.ok('config.leer').reposicion)), { diasEntrega: 5, diasCobertura: 20, confianza: 98 });
  const n = e.g.tabla(e.ssA, 'Pedidos')[0]; e.admin.ok('pedidos.descartar', { pedidoId: n.pedidoId, version: n.version });

  // Celular
  const c = await abrir('admin', { width: 390, height: 844 });
  for (const [m, b, f] of [['Pedidos', 'Reponer', 'r6-celular-reponer'], ['Productos', 'Proveedores', 'r7-celular-asignar']]) {
    await c.click('button:text-is("Menú")'); await menu(c, m); await c.click('main >> button:text-is("' + b + '")'); await c.waitForSelector('main h1:text-matches("Reponer|Proveedor de")');
    assert.ok(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth), b + ': no hay desborde');
    await foto(c, f);
  }
  assert.deepEqual(errores, []);
  await nav.close(); servidor.close();
  console.log('Reposición en pantalla: correcto');
})().catch((x) => { console.error(x); process.exit(1); });
