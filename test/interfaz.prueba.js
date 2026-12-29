/** Prueba de punta a punta en Chrome contra el simulador. Uso: node test/interfaz.prueba.js [carpeta de capturas] [csv a importar] [logo] */
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { e, servidor, cortarProxima, conDemora } = require('../tools/servidor-local');

const [, , salida, csv, logo] = process.argv;

/** Video de cámara simulada con un código de barras real, dibujado barra por barra (EAN-13 del estándar GS1). */
const CODIGO = '4006381333931';
const VIDEO = path.join(os.tmpdir(), 'runo-camara.y4m');
function grabarCamara() {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const R = L.map((x) => x.replace(/./g, (b) => (b === '1' ? '0' : '1'))), G = R.map((x) => [...x].reverse().join(''));
  const m = '101' + [...CODIGO.slice(1, 7)].map((d, i) => ('LGLLGG'[i] === 'L' ? L : G)[d]).join('') + '01010' + [...CODIGO.slice(7)].map((d) => R[d]).join('') + '101';
  const an = 640, al = 480, y = Buffer.alloc(an * al, 235);
  for (let f = 140; f < 340; f++) for (let i = 0; i < m.length * 4; i++) if (m[i >> 2] === '1') y[f * an + 130 + i] = 16;
  const cuadro = Buffer.concat([Buffer.from('FRAME\n'), y, Buffer.alloc((an * al) / 2, 128)]);
  fs.writeFileSync(VIDEO, Buffer.concat([Buffer.from(`YUV4MPEG2 W${an} H${al} F10:1 Ip A1:1 C420jpeg\n`), cuadro, cuadro, cuadro]));
}
grabarCamara();
(async () => {
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + servidor.address().port + '/';
  const nav = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + VIDEO] });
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
  await a.click('button:text-is("Revisar")');
  await a.waitForSelector('text=/Revisión: \\d+ nuevos, 0 con errores/');
  await foto(a, '01-importar');
  await a.click('text=/^Importar \\d+ productos/');
  await a.waitForSelector('main h1:text-is("Productos")');
  const cargados = e.g.tabla(e.ssA, 'Productos').length;
  await a.waitForSelector('td:has-text("Sin código")');
  // Actualizar por CSV, desde un archivo guardado por Excel (Windows-1252): mismo nombre y marca, sin duplicar
  const uno = e.g.tabla(e.ssA, 'Productos').find((p) => /[áéíóúñ]/.test(p.nombre) && p.marca) || e.g.tabla(e.ssA, 'Productos')[0];
  const excel = path.join(os.tmpdir(), 'productos-latin1.csv');
  fs.writeFileSync(excel, Buffer.from('Nombre;Marca;Precio;A revisar\n' + uno.nombre + ';' + uno.marca + ';1.234,50;-', 'latin1'));
  await a.click('text=Importar');
  await a.setInputFiles('input[type=file]', excel);
  await a.getByLabel('Actualizar también los productos ya cargados').check();
  await a.click('button:text-is("Revisar")');
  await a.waitForSelector('text=/Revisión: 0 nuevos, 1 para actualizar, 0 con errores/');
  await foto(a, '01-actualizar');
  await a.click('button:text-is("Actualizar 1 producto")');
  await a.waitForSelector('main h1:text-is("Productos")');
  assert.deepEqual([e.g.tabla(e.ssA, 'Productos').length, e.g.tabla(e.ssA, 'Productos').find((p) => p.productoId === uno.productoId).precio], [cargados, 1234.5]);
  if (csv) {
    // Repetir la importación no duplica nada
    const cats = e.g.tabla(e.ssA, 'Categorias').map((c) => c.nombre).sort();
    assert.deepEqual(cats, ['Bebidas', 'Comestibles', 'Limpieza', 'Quesos y salames']);
    assert.equal(e.g.tabla(e.ssA, 'Stock').length, 0);
    await a.click('text=Importar'); await a.fill('textarea', fs.readFileSync(csv, 'utf8')); await a.click('button:text-is("Revisar")');
    await a.waitForSelector('text=/Revisión: 0 nuevos, 0 con errores, ' + cargados + ' ya cargados/');
    await menu(a, 'Productos');
  }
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
  await menu(a, 'Inventarios');
  await a.click('main >> button:text-is("Recuento")');
  const cajas = a.locator('td input');
  await cajas.first().waitFor();
  await cajas.nth(0).fill('24'); await cajas.nth(1).fill('10,5');
  await foto(a, '02-recuento');
  await a.click('text=Guardar recuento');
  await a.waitForSelector('main h1:text-is("Inventarios")');
  assert.equal(e.g.tabla(e.ssA, 'MovStock').length, 2);
  await foto(a, '03-inventarios'); await sinDesborde(a, 'inventarios');

  // Códigos: generar uno interno, verlo dibujado y volver a leer lo dibujado con el lector real
  await menu(a, 'Productos');
  await a.locator('tbody tr').first().click();
  await a.click('text=Generar código interno');
  await a.waitForSelector('dialog .muestra svg');
  const interno = (await a.getAttribute('dialog .muestra svg', 'aria-label')).replace('Código ', '');
  assert.match(interno, /^20\d{11}$/);
  const leer = (cod) => a.evaluate(async (c) => {
    const s = dibujarCodigo(c, 60); s.setAttribute('width', 460); s.setAttribute('height', 120); s.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const i = new Image(); i.src = 'data:image/svg+xml,' + encodeURIComponent(s.outerHTML); await i.decode();
    const k = h('canvas', { width: 500, height: 160 }), x = k.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 500, 160); x.drawImage(i, 20, 20);
    return (await lectorCodigos())(k);
  }, cod);
  for (const c of [interno, CODIGO, 'MILLER-08/b', '036000291452']) assert.equal((await leer(c)).replace(/^0(?=\d{12}$)/, ''), c, 'lectura de ' + c);
  await foto(a, '03b-codigo');
  await a.click('dialog .cerrar');
  await a.click('text=Etiquetas');
  await a.locator('td input').first().fill('4');
  await a.evaluate(() => { window.print = () => { window.impreso = document.getElementById('impresion').innerHTML; }; });
  await a.click('main >> button:text-is("Imprimir")');
  await a.waitForFunction(() => (window.impreso || '').split('<path').length === 5);
  await a.emulateMedia({ media: 'print' }); await foto(a, '03c-etiquetas'); await a.emulateMedia({ media: null });

  // Alertas: probar antes de guardar
  await menu(a, 'Inventarios'); await a.click('main >> button:text-is("Alertas")');
  await a.getByLabel('Stock mínimo general').fill('12');
  await a.waitForSelector('text=1 producto avisaría');
  await a.click('main >> button:text-is("Guardar")'); await a.waitForSelector('text=Alertas guardadas.'); await foto(a, '03d-alertas');

  // Ingreso: la cámara lee un código desconocido, se vincula a un producto y suma stock; sin saldo, pide confirmar
  await menu(a, 'Ingresos');
  await a.click('text=Escanear código');
  const [cam] = await Promise.all([a.context().waitForEvent('page'), a.click('dialog >> text=Abrir cámara')]);
  cam.on('pageerror', (x) => errores.push('escáner: ' + x));
  await cam.waitForSelector('#estado b:has-text("Código sin registrar")');
  await foto(cam, '03e-escaner');
  await a.waitForSelector('dialog .lectura.ojo:has-text("' + CODIGO + '")');
  await cam.click('#listo');
  await a.waitForSelector('dialog h2:has-text("Código sin registrar")');
  await foto(a, '03f-vincular');
  await a.locator('dialog .resultados button').nth(1).click();
  await a.getByLabel('Suma por lectura').fill('6');
  await a.click('dialog footer >> text=Vincular');
  await a.waitForSelector('main .linea');
  assert.equal(await a.locator('main .linea input').first().inputValue(), '6');
  await a.getByLabel('Costo de cada una').fill('100');
  await a.click('text=Agregar gasto'); await a.getByLabel('Importe del gasto adicional').fill('60');
  await foto(a, '03g-ingreso'); await sinDesborde(a, 'ingresos');
  await a.click('text=Confirmar ingreso');
  await a.waitForSelector('dialog h2:has-text("Saldo insuficiente")');
  await foto(a, '03h-saldo');
  await a.click('text=Registrar igual');
  await a.waitForSelector('dialog >> text=NO FISCAL');
  await foto(a, '03i-ingreso-registrado');
  await a.click('dialog .cerrar');
  assert.equal(e.g.tabla(e.ssA, 'IngresosDetalle')[0].costoFinalBase, 100, 'el flete no entra en el costo');
  assert.equal(e.g.tabla(e.ssA, 'CodigosBarras').filter((c) => String(c.codigo) === CODIGO)[0].cantidad, 6);
  assert.ok(e.g.tabla(e.ssA, 'Auditoria').some((x) => x.accion === 'EGRESO_SIN_SALDO'));
  // La misma lectura en Ventas, por foto y por lector USB
  await menu(a, 'Ventas');
  await a.fill('input[type=search]', CODIGO); await a.press('input[type=search]', 'Enter');
  await a.waitForSelector('main .linea');
  assert.equal(await a.locator('main .linea input').first().inputValue(), '6');
  const lamina = await a.evaluate((c) => new Promise((ok) => { const s = dibujarCodigo(c, 60); s.setAttribute('width', 700); s.setAttribute('height', 300); s.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); const i = new Image(); i.onload = () => { const k = h('canvas', { width: 1200, height: 900 }), x = k.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 1200, 900); x.drawImage(i, 250, 300); ok(k.toDataURL('image/png').split(',')[1]); }; i.src = 'data:image/svg+xml,' + encodeURIComponent(s.outerHTML); }), CODIGO);
  await a.click('text=Escanear código');
  await a.setInputFiles('dialog input[type=file]', { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(lamina, 'base64') });
  await a.waitForSelector('dialog .lectura.bien:has-text("Cantidad: 12")');
  await foto(a, '03j-venta-escaner');
  await a.click('dialog footer >> text=Listo');
  // Venta por kg de algo que se lleva por unidad (o al revés), con el peso indicado en el momento
  const unidad = a.locator('main .linea select').first();
  await unidad.selectOption('alt');
  await a.getByLabel(/^Kg por unidad de/).fill('0,5');
  await a.waitForSelector('main .linea >> text=/c\\/u · (6|24) (unidades|kg)/');
  await foto(a, '03k-venta-alternativa');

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
  assert.deepEqual(await o.$$eval('.lateral button[data-v]', (l) => l.map((b) => b.textContent)), ['Inicio', 'Ventas', 'Inventarios', 'Productos', 'Clientes']);
  await menu(o, 'Inventarios'); await o.waitForSelector('main h1:text-is("Inventarios")');
  assert.equal(await o.locator('main >> button:text-is("Recuento")').count(), 0);
  await foto(o, '10b-inventarios-celular'); await sinDesborde(o, 'inventarios celular');
  await menu(o, 'Ventas');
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
  await o.click('dialog .cerrar');

  // Corte de red después de grabar: queda pendiente, sobrevive a la recarga y al reintentar no duplica
  await a.bringToFront();
  await menu(a, 'Ventas');
  await a.waitForSelector('.resultados button');
  await a.locator('.resultados button:not(:disabled)').nth(1).click();
  await a.locator('.descuento select').selectOption('PORCENTAJE');
  await a.locator('.descuento input').fill('7,5');
  await a.click('main summary');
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
  await menu(a, 'Ventas');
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
  await menu(a, 'Socios');
  await a.click('text=Registrar aporte');
  await a.getByLabel('Importe total').fill('100.000,01');
  const partes = a.locator('dialog td input');
  await partes.nth(0).fill('70'); await a.waitForSelector('text=Falta asignar 30 %.');
  await partes.nth(1).fill('30'); await a.waitForSelector('text=La división cierra.');
  await foto(a, '06b-aporte');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('td:has-text("70.000,01")');
  assert.deepEqual(e.g.tabla(e.ssA, 'Aportes').map((x) => x.importe), [70000.01, 30000]);
  await a.click('text=Registrar retiro');
  await a.getByLabel('Importe').fill('2000');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('text=Guardado.');
  await a.waitForFunction(() => /2\.000,00/.test(document.querySelector('main').textContent));
  await foto(a, '07-socios');

  // Anulación desde el historial
  await menu(a, 'Ventas');
  await a.locator('tbody tr').first().click();
  await a.click('text=Anular venta');
  await a.getByLabel('Motivo').fill('Prueba');
  await a.click('dialog footer >> text=Anular');
  await a.waitForSelector('.marca:has-text("Anulada")');

  for (const v of ['Caja', 'Proveedores', 'KPIs', 'Ventas', 'Usuarios', 'Configuración', 'Inicio']) {
    await menu(a, v);
    await a.waitForSelector(`main h1`); await a.waitForSelector('.cargando', { state: 'detached' });
    await foto(a, '08-' + v); await sinDesborde(a, v);
    assert.equal(await a.locator('.aviso.mal').count(), 0, v);
  }
  // Exportar respeta el filtro y no deja fórmulas
  await menu(a, 'Ventas');
  await a.getByLabel('Estado').selectOption('ANULADA');
  await a.waitForSelector('text=/Ventas vigentes: 0/');
  const [baja] = await Promise.all([a.waitForEvent('download'), a.click('text=Exportar a Excel (CSV)')]);
  const planilla = fs.readFileSync(await baja.path(), 'utf8');
  assert.equal(planilla.split('\r\n').length, 1 + ventas().filter((v) => v.estado === 'ANULADA').length);
  assert.equal(await a.evaluate(() => celdaCsv('=HYPERLINK("x")')), '"\'=HYPERLINK(""x"")"');
  assert.equal(await a.evaluate(() => celdaCsv('$\u00a01.234,50')), '1234,50');
  await a.evaluate(() => { window.print = () => { window.impreso = document.getElementById('impresion').textContent; }; });
  await a.click('text=Imprimir o guardar PDF');
  await a.waitForFunction(() => /Estado: Anuladas/.test(window.impreso || ''));
  // El dueño no ve la plataforma; el Super Admin sí, y puede respaldar y restaurar
  assert.equal(await a.locator('.lateral button:text-is("Auditoría"), .lateral button:text-is("Plataforma")').count(), 0);
  const s = await abrir('plataforma', { width: 1280, height: 850 });
  await menu(s, 'Plataforma'); await s.locator('tr:has-text("los-millers") >> text=Respaldar').click();
  await s.waitForSelector('.marca:has-text("Verificado")'); await foto(s, '09b-plataforma'); await sinDesborde(s, 'plataforma');
  await s.locator('button:text-is("Restaurar")').first().click(); await s.click('dialog footer >> text=Restaurar');
  await s.waitForSelector('text=Stock y movimientos coinciden.'); await s.click('dialog .cerrar');
  await menu(s, 'Auditoría'); await s.waitForSelector('td:has-text("empresa restaurada")'); await foto(s, '09c-auditoria'); await sinDesborde(s, 'auditoría');
  await menu(a, 'Usuarios');
  await a.click('td:has-text("Empleado")');
  await foto(a, '09-permisos');
  await a.click('dialog >> text=Guardar');
  await a.waitForSelector('text=Guardado.');
  await a.setViewportSize({ width: 390, height: 844 });
  for (const v of ['Productos', 'Clientes', 'Caja', 'Socios', 'Ventas', 'Ingresos', 'KPIs']) {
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
