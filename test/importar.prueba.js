/** Importación de ventas en Chrome contra el simulador, con archivos de tres formatos. Uso: node test/importar.prueba.js [carpeta de capturas] */
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { e, servidor, cortarProxima } = require('../tools/servidor-local');

const salida = process.argv[2];
const ejemplo = (n) => path.join(__dirname, 'ejemplos', n);
const t = (n) => e.g.tabla(e.ssA, n);
const alta = (d) => e.admin.ok('productos.guardar', Object.assign({ unidadBase: 'unidad' }, d)).productoId;

(async () => {
  const cola = alta({ nombre: 'Demo cola', sku: 'COLA-1', precio: 1000, costo: 600, presentaciones: [{ nombre: 'Pack x6', factor: 6, precio: 5500 }] });
  alta({ nombre: 'Demo queso', sku: 'QUE-9', unidadBase: 'kg', precio: 6550 });
  const pack = e.admin.ok('productos.catalogo').productos.find((p) => p.productoId === cola).presentaciones[0].presentacionId;
  e.admin.ok('codigos.vincular', { codigo: '7790001000026', productoId: cola, presentacionId: pack });
  e.admin.ok('stock.contar', { items: [{ productoId: cola, contado: 100 }] });

  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + servidor.address().port + '/';
  const nav = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const errores = [];
  const abrir = async (como, tam) => {
    const p = await (await nav.newContext({ viewport: tam, locale: 'es-AR' })).newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (x) => errores.push(como + ': ' + x));
    p.on('console', (m) => { if (m.type() === 'error' && !/502|404/.test(m.text())) errores.push(m.text()); });
    await p.goto(url + '?como=' + como);
    await p.waitForSelector('main h1');
    return p;
  };
  const foto = async (p, n) => { if (salida) { await p.waitForTimeout(150); await p.screenshot({ path: salida + '/' + n + '.png', fullPage: true }); } };
  const sinDesborde = async (p, n) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'desborde horizontal en ' + n);
  const a = await abrir('admin', { width: 1280, height: 850 });
  const entrar = async () => { await a.click('.lateral button:text-is("Ventas")'); await a.click('main >> button:text-is("Importar CSV")'); await a.waitForSelector('main h1:text-is("Importar ventas")'); };
  const cifra = (n) => a.locator('section:has(h2:text-is("3. Revisión")) .cifra b').nth(n).textContent();

  // Archivo en Latin-1 (como lo guardan muchos sistemas de Windows), por selección de archivo
  await entrar();
  const latino = path.join(os.tmpdir(), 'ventas-latin1.csv');
  fs.writeFileSync(latino, Buffer.from(fs.readFileSync(ejemplo('a-renglones-punto-y-coma.csv'), 'utf8'), 'latin1'));
  await a.setInputFiles('input[type=file]', latino);
  await a.click('button:text-is("Continuar")');
  await a.waitForSelector('text=Escribí de qué sistema viene');
  await a.getByLabel('Sistema de origen').fill('Facturador demo');
  await a.click('button:text-is("Continuar")');
  await a.waitForSelector('h2:text-is("2. Qué es cada columna")');
  assert.equal(await a.getByLabel('Número de comprobante').inputValue(), 'Número', 'los acentos del archivo se leen bien');
  await foto(a, 'i1-columnas'); await sinDesborde(a, 'columnas');
  await a.click('button:text-is("Revisar ventas")');
  await a.waitForSelector('h2:text-is("Productos para vincular")');
  assert.deepEqual([await cifra(0), await cifra(1), await cifra(2)], ['2', '0', '3']);
  await foto(a, 'i2-revision'); await sinDesborde(a, 'revisión');
  assert.equal(t('Ventas').length, 0);

  // Crear el producto que falta sin salir de la importación, y vincularlo con su equivalencia
  await a.click('button:text-is("Vincular o crear")');
  await a.click('dialog >> button:text-is("Crear producto")');
  await a.getByLabel('Precio por unidad base').fill('400');
  await a.click('dialog >> button:text-is("Guardar")');
  await a.waitForSelector('dialog h2:text-is("Vincular producto")');
  await a.getByLabel('del archivo equivale').fill('12');
  await foto(a, 'i3-vincular');
  await a.click('dialog >> button:text-is("Vincular")');
  await a.waitForSelector('h2:text-is("Clientes a cuenta corriente para definir")');
  await a.locator('select[aria-label*="Kiosco Sur"]').selectOption('CREAR');
  await a.click('section:has(h2:text-is("3. Revisión")) >> button:text-is("Aplicar")');
  await a.waitForSelector('button:text-is("Importar 3 ventas")');

  // Cambiar algo obliga a revisar de nuevo; se importa con corte de red y no se duplica
  await a.getByLabel('Descontar stock').uncheck();
  assert.equal(await a.locator('button:text-is("Importar 3 ventas")').count(), 0);
  await a.getByLabel('Descontar stock').check();
  await a.click('button:text-is("Revisar ventas")');
  await a.click('button:text-is("Importar 3 ventas")');
  await a.waitForSelector('dialog >> text=/no se importarán/');
  await foto(a, 'i4-avisos');
  cortarProxima('despues');
  await a.click('text=Confirmar igual');
  await a.waitForSelector('text=Sin confirmar:');
  await a.click('button:text-is("Reintentar")');
  await a.waitForSelector('text=Confirmado:');
  assert.equal(t('Ventas').length, 3);
  assert.equal(t('MovStock').filter((m) => m.refTipo === 'VENTA').reduce((x, m) => x + m.cantidadBase, 0), -(2 + 6 + 1.5 + 24));

  // Mismo archivo: todo figura como ya importado, y las columnas quedaron guardadas
  await entrar();
  assert.equal(await a.getByLabel('Sistema de origen').inputValue(), 'Facturador demo');
  await a.setInputFiles('input[type=file]', latino);
  await a.click('button:text-is("Continuar")');
  await a.waitForSelector('text=Se usan las columnas que guardaste');
  await a.click('button:text-is("Revisar ventas")');
  await a.waitForSelector('.marca:text-is("Omitir (ya importada)")');
  assert.deepEqual([await cifra(0), await cifra(1), await cifra(2)], ['0', '3', '2']);
  assert.ok(await a.locator('button:text-is("Importar 0 ventas")').isDisabled());
  await foto(a, 'i5-repetido');
  const [baja] = await Promise.all([a.waitForEvent('download'), a.locator('section:has(h2:text-is("3. Revisión")) >> text=Exportar a Excel (CSV)').click()]);
  assert.match(fs.readFileSync(await baja.path(), 'utf8'), /Omitir \(ya importada\);[\d ]+;Factura B 0003-00000101;05\/12\/2026/);

  // Otro formato, pegado: títulos en la cuarta fila, punto decimal y medio de pago por definir
  await entrar();
  await a.getByLabel('Sistema de origen').fill('Tienda web');
  await a.click('summary:text-is("O pegar el contenido")');
  await a.getByLabel('Contenido del CSV').fill(fs.readFileSync(ejemplo('b-coma-punto-decimal.csv'), 'utf8'));
  await a.click('button:text-is("Continuar")');
  await a.waitForSelector('h2:text-is("2. Qué es cada columna")');
  assert.equal(await a.getByLabel('Decimales').inputValue(), '.');
  await a.click('button:text-is("Revisar ventas")');
  await a.waitForSelector('h2:text-is("Medios de pago para definir")');
  await a.locator('select[aria-label*="Tarjeta"]').selectOption('credito');
  await a.click('section:has(h2:text-is("3. Revisión")) >> button:text-is("Aplicar")');
  await a.click('button:text-is("Vincular o crear")');
  await a.getByLabel('Buscar producto').fill('papas');
  await a.locator('dialog select').selectOption({ index: 0 });
  await a.getByLabel('del archivo equivale').fill('1');
  await a.click('dialog >> button:text-is("Vincular")');
  await a.click('button:text-is("Importar 2 ventas")');
  await a.waitForSelector('text=/Revisá antes|Importación de/');
  if (await a.locator('text=Confirmar igual').count()) await a.click('text=Confirmar igual');
  await a.waitForSelector('dialog >> text=/^Lote imp_/');
  await foto(a, 'i6-reporte');
  assert.equal(t('Ventas').length, 5);

  // Anular el lote desde su reporte
  await a.click('dialog >> button:text-is("Anular importación")');
  await a.getByLabel('Motivo').fill('Prueba');
  await a.click('dialog footer >> text=Anular');
  await a.waitForSelector('td .marca:text-is("Anulada")');
  assert.deepEqual(t('Ventas').map((v) => v.estado), ['CONFIRMADA', 'CONFIRMADA', 'CONFIRMADA', 'ANULADA', 'ANULADA']);
  await foto(a, 'i7-historial'); await sinDesborde(a, 'historial');
  await a.click('.lateral button:text-is("Ventas")');
  await a.getByLabel('Origen').selectOption('EXTERNO_CSV');
  await a.click('td:has-text("Factura A 0003-00000101")');
  await a.waitForSelector('dialog >> text=/Importada de Facturador demo/');
  await foto(a, 'i8-venta');
  await a.click('dialog .cerrar');
  await a.click('.lateral button:text-is("Configuración")');
  await a.waitForSelector('h2:text-is("Preparación para facturar (ARCA)")');
  await a.locator('section', { hasText: 'Preparación para facturar' }).getByLabel('CUIT').fill('20-11111111-2');
  await a.locator('section', { hasText: 'Preparación para facturar' }).getByText('Guardar').click();
  await a.waitForSelector('text=Configuración guardada.');
  assert.equal(t('Config_Fiscal_Futura')[0].cuit_empresa, '20111111112');

  // Flete de un ingreso: figura en Gastos y no se anula aparte
  e.admin.ok('ingresos.confirmar', { items: [{ productoId: cola, cantidad: 1, costoUnitario: 100 }], adicionales: [{ concepto: 'Flete', importe: 50 }], pagos: [{ medioId: 'efectivo', importe: 150 }], avisosAceptados: ['SALDO_INSUFICIENTE'] });
  await a.click('.lateral button:text-is("Gastos")');
  await a.waitForSelector('td:has-text("Se anula con el ingreso")');
  await foto(a, 'i9-gastos');

  // Celular, y operador sin permiso
  await a.setViewportSize({ width: 390, height: 844 });
  await a.click('.barra button'); await a.click('.lateral button:text-is("Ventas")');
  await a.click('main >> button:text-is("Importar CSV")');
  await a.getByLabel('Sistema de origen').fill('Facturador demo');
  await a.setInputFiles('input[type=file]', latino);
  await a.click('button:text-is("Continuar")');
  await a.click('button:text-is("Revisar ventas")');
  await a.waitForSelector('.marca:text-is("Omitir (ya importada)")');
  await foto(a, 'i10-celular'); await sinDesborde(a, 'celular');
  const o = await abrir('operador', { width: 1280, height: 850 });
  await o.click('.lateral button:text-is("Ventas")');
  await o.waitForSelector('.resultados button');
  assert.equal(await o.locator('button:text-is("Importar CSV")').count(), 0);
  assert.deepEqual(errores, []);
  await nav.close(); servidor.close();
  console.log('Importación en pantalla: correcto');
})().catch((x) => { console.error(x); process.exit(1); });
