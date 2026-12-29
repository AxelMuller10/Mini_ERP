/**
 * Importación de ventas de otros sistemas por CSV. No depende de ningún sistema en particular: las columnas, el formato de números
 * y fechas y los medios de pago se definen en un mapeo que se guarda por empresa y por sistema de origen.
 *  1. Filas con el mismo comprobante forman una sola venta. Sin número de comprobante, cada fila es una venta.
 *  2. Una venta ya importada no se repite: se reconoce por sistema + comprobante o, si no hay número, por su contenido. Nunca se pisa.
 *  3. Cada venta entra completa o no entra. Todo el lote se graba en una sola escritura atómica, con el bloqueo tomado.
 *  4. Los importes son los del archivo: no se recalculan con los precios ni las promociones de RUNO.
 *  5. Anular un lote compensa stock, caja y cuentas corrientes, conserva las ventas como anuladas y permite volver a importarlas.
 */
function accionesImportador_() {
  const e = { ambito: 'empresa', permiso: 'ventas.importar' };
  const w = { escribe: true };
  return {
    'importacion.leer': Object.assign({}, e, { fn: leerArchivo_ }),
    'importacion.previsualizar': Object.assign({}, e, { fn: previsualizarImportacion_ }),
    'importacion.guardarMapeo': Object.assign({}, e, w, { fn: guardarMapeo_ }),
    'importacion.vincular': Object.assign({}, e, w, { fn: vincularExterno_ }),
    'importacion.aplicar': Object.assign({}, e, w, { fn: aplicarImportacion_ }),
    'importacion.lotes': Object.assign({}, e, { fn: listarImportaciones_ }),
    'importacion.reporte': Object.assign({}, e, { fn: reporteImportacion_ }),
    'importacion.anular': Object.assign({}, e, w, { fn: anularImportacion_ })
  };
}

const MAX_FILAS_IMPORTACION = 1000;
const A_CUENTA = 'CUENTA_CORRIENTE';

/** Datos que se pueden tomar del archivo, con los títulos que suelen usar los sistemas de facturación. */
const CAMPOS_IMPORTACION = [
  { k: 'fecha', t: 'Fecha', obligatorio: true, s: ['fecha', 'fecha emision', 'fecha de emision', 'fecha comprobante', 'fecha venta', 'fecha factura', 'fecha y hora', 'emision', 'dia', 'date', 'created at'] },
  { k: 'tipo_comprobante', t: 'Tipo de comprobante', s: ['tipo', 'tipo comprobante', 'tipo de comprobante', 'tipo cbte', 'tipo comp', 'letra'] },
  { k: 'punto_venta', t: 'Punto de venta', s: ['punto de venta', 'pto vta', 'pto venta', 'pv', 'sucursal'] },
  { k: 'comprobante_externo', t: 'Número de comprobante', s: ['comprobante', 'numero', 'nro', 'n', 'numero comprobante', 'numero de comprobante', 'nro comprobante', 'nro de comprobante', 'n comprobante', 'numero desde', 'factura', 'nro factura', 'n factura', 'numero de factura', 'ticket', 'nro ticket', 'numero de pedido', 'pedido', 'orden', 'order', 'invoice number', 'id venta'] },
  { k: 'sku_o_codigo_barra', t: 'Código del producto (SKU o barras)', s: ['sku', 'codigo', 'cod', 'codigo producto', 'codigo de producto', 'cod producto', 'codigo articulo', 'cod articulo', 'cod art', 'codigo de barras', 'codigo barras', 'ean', 'articulo codigo', 'lineitem sku'] },
  { k: 'descripcion', t: 'Descripción del producto', s: ['descripcion', 'producto', 'articulo', 'detalle', 'item', 'concepto', 'nombre del producto', 'nombre producto', 'descripcion producto', 'descripcion articulo', 'lineitem name'] },
  { k: 'cantidad', t: 'Cantidad', obligatorio: true, s: ['cantidad', 'cant', 'unidades', 'qty', 'quantity', 'cantidad vendida', 'lineitem quantity'] },
  { k: 'unidad', t: 'Unidad de medida', s: ['unidad', 'unidad de medida', 'unidad medida', 'um', 'u medida', 'u m', 'medida', 'presentacion'] },
  { k: 'precio_unitario', t: 'Precio unitario', s: ['precio', 'precio unitario', 'precio unit', 'p unitario', 'p unit', 'pu', 'unitario', 'precio final', 'precio venta', 'price', 'lineitem price'] },
  { k: 'importe_linea', t: 'Importe del renglón', s: ['importe', 'importe linea', 'importe renglon', 'total linea', 'total renglon', 'total item', 'subtotal', 'neto linea'] },
  { k: 'descuento', t: 'Descuento', s: ['descuento', 'dto', 'desc', 'bonificacion', 'bonif', 'descuento linea', 'discount'] },
  { k: 'medio_pago', t: 'Medio de pago', s: ['medio de pago', 'medio pago', 'forma de pago', 'forma pago', 'condicion de venta', 'condicion venta', 'cond venta', 'pago', 'payment method'] },
  { k: 'cliente_opcional', t: 'Cliente', s: ['cliente', 'razon social', 'nombre cliente', 'nombre del cliente', 'receptor', 'denominacion receptor', 'comprador', 'customer'] },
  { k: 'cae', t: 'CAE (si ya fue facturada)', s: ['cae', 'nro cae', 'numero cae', 'cod autorizacion', 'codigo de autorizacion'] }
];

/* ---- Lectura del archivo ---- */

/** Para comparar títulos, unidades y nombres: sin tildes, signos ni espacios de más. */
function clave_(s) { return normalizar_(s).replace(/[^a-z0-9]+/g, ' ').trim(); }

/** Separa registros respetando comillas. n es el número de fila tal como se ve en una planilla. */
function leerCsv_(texto) {
  let t = texto.replace(/^\uFEFF/, '');
  let sep = null;
  const directiva = /^sep=(.)\r?\n/i.exec(t);
  const lineas = t.split('\n').filter((l) => l.trim()).slice(0, 20).map((l) => l.replace(/"[^"]*"/g, ''));
  if (directiva) sep = directiva[1];
  else {
    // El separador es el que aparece la misma cantidad de veces en más filas.
    let mejor = 0;
    [';', '\t', ','].forEach((s) => {
      const veces = {};
      lineas.forEach((l) => { const n = l.split(s).length - 1; if (n) veces[n] = (veces[n] || 0) + 1; });
      Object.keys(veces).forEach((n) => { if (veces[n] * Math.sqrt(n) > mejor) { mejor = veces[n] * Math.sqrt(n); sep = s; } });
    });
  }
  if (!sep) fallo_('No se reconocen columnas: el archivo tiene que ser un CSV separado por coma, punto y coma o tabulación.');
  const registros = [[]];
  let campo = '', comillas = false;
  const cerrar = () => { registros[registros.length - 1].push(campo); campo = ''; };
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (comillas) {
      if (c !== '"') campo += c;
      else if (t[i + 1] === '"') { campo += '"'; i++; } else comillas = false;
    } else if (c === '"' && !campo.trim()) { comillas = true; campo = ''; } else if (c === sep) cerrar();
    else if (c === '\n') { cerrar(); registros.push([]); } else if (c !== '\r') campo += c;
  }
  cerrar();
  if (comillas) fallo_('El archivo tiene una comilla sin cerrar.');
  return { separador: sep, filas: registros.map((celdas, i) => ({ n: i + 1, celdas: celdas.map((x) => x.trim()) })).filter((f) => f.celdas.some((x) => x) && !(directiva && f.n === 1)) };
}

/** Los títulos no siempre están en la primera fila: algunos sistemas anteponen el nombre del reporte. */
function detectarEncabezado_(filas) {
  let mejor = filas[0], puntos = 0;
  filas.slice(0, 15).forEach((f) => {
    const p = f.celdas.filter((c) => CAMPOS_IMPORTACION.some((x) => x.s.indexOf(clave_(c)) >= 0)).length;
    if (p > puntos) { mejor = f; puntos = p; }
  });
  return mejor.n;
}

function tabular_(texto, filaEncabezado) {
  if (typeof texto !== 'string' || !texto.trim()) fallo_('El archivo está vacío.');
  if (texto.length > 2e6) fallo_('El archivo es demasiado grande. Exportá un período más corto.');
  const csv = leerCsv_(texto);
  if (!csv.filas.length) fallo_('El archivo está vacío.');
  const n = filaEncabezado || detectarEncabezado_(csv.filas);
  const cab = csv.filas.find((f) => f.n === n) || fallo_('La fila de títulos ' + n + ' está vacía o no existe.');
  const vistos = {};
  const columnas = cab.celdas.map((c, i) => {
    const base = c.slice(0, 100) || 'Columna ' + (i + 1);
    vistos['c' + base] = (vistos['c' + base] || 0) + 1;
    return vistos['c' + base] > 1 ? base + ' (' + vistos['c' + base] + ')' : base;
  });
  const filas = csv.filas.filter((f) => f.n > n);
  if (!filas.length) fallo_('El archivo tiene títulos pero ninguna venta.');
  if (filas.length > MAX_FILAS_IMPORTACION) {
    fallo_('El archivo tiene ' + filas.length + ' filas y el máximo es ' + MAX_FILAS_IMPORTACION + '. Exportalo por períodos más cortos: si se superponen, lo ya importado se omite solo.');
  }
  return { separador: csv.separador, filaEncabezado: n, columnas, filas };
}

function sugerirMapeo_(t) {
  const columnas = {};
  const libres = t.columnas.slice();
  const titulos = t.columnas.map(clave_);
  const tomar = (campo, i) => { if (i >= 0 && libres[i] !== null && !columnas[campo.k]) { columnas[campo.k] = t.columnas[i]; libres[i] = null; } };
  // Primero coincidencia exacta, respetando el orden de preferencia; después, títulos que contienen el nombre buscado.
  CAMPOS_IMPORTACION.forEach((c) => c.s.forEach((s) => tomar(c, titulos.findIndex((x, i) => x === s && libres[i] !== null))));
  CAMPOS_IMPORTACION.filter((c) => c.obligatorio || ['descripcion', 'sku_o_codigo_barra', 'precio_unitario', 'medio_pago', 'cliente_opcional'].indexOf(c.k) >= 0)
    .forEach((c) => c.s.filter((s) => s.length >= 5).forEach((s) => tomar(c, titulos.findIndex((x, i) => libres[i] !== null && (' ' + x + ' ').indexOf(' ' + s + ' ') >= 0))));
  const valores = (k) => { const i = t.columnas.indexOf(columnas[k]); return i < 0 ? [] : t.filas.map((f) => f.celdas[i] || '').filter(Boolean); };
  const numeros = ['precio_unitario', 'importe_linea', 'cantidad', 'descuento'].reduce((a, k) => a.concat(valores(k)), []).map((x) => x.replace(/[^\d.,]/g, ''));
  const coma = numeros.filter((x) => /,\d{1,2}$|,\d{4,}$|\.\d{3},/.test(x)).length;
  const punto = numeros.filter((x) => /\.\d{1,2}$|\.\d{4,}$|,\d{3}\./.test(x)).length;
  const partes = valores('fecha').map((x) => /^(\d{1,2})[/.-](\d{1,2})[/.-]/.exec(x)).filter(Boolean);
  return {
    columnas, filaEncabezado: t.filaEncabezado, decimal: punto > coma ? '.' : ',',
    ordenFecha: partes.some((p) => Number(p[2]) > 12) && !partes.some((p) => Number(p[1]) > 12) ? 'MDA' : 'DMA',
    descuentoTipo: 'IMPORTE', continuar: valores('comprobante_externo').length > 0 && valores('comprobante_externo').length < t.filas.length && valores('fecha').length < t.filas.length,
    compararSku: true, canalId: null, medioDefecto: null, medios: [], clientes: []
  };
}

/** Títulos, muestra y mapeo propuesto: el guardado para ese sistema si sirve, o el que se deduce del archivo. */
function leerArchivo_(ctx, datos) {
  const sistema = datos.sistema ? texto_(datos.sistema, 'Sistema de origen', { max: 60 }) : null;
  const guardada = sistema && ctx.config.importacion.plantillas.find((p) => clave_(p.sistema) === clave_(sistema));
  const pedida = numero_(datos.filaEncabezado, 'Fila de títulos', { min: 1, max: 50, decimales: 0 });
  const t = tabular_(datos.texto, pedida);
  const mapeo = sugerirMapeo_(t);
  let deGuardada = false;
  if (guardada) {
    const usadas = Object.keys(guardada.mapeo.columnas).map((k) => guardada.mapeo.columnas[k]);
    if (usadas.every((c) => t.columnas.indexOf(c) >= 0)) { Object.assign(mapeo, guardada.mapeo, { filaEncabezado: t.filaEncabezado }); deGuardada = true; }
  }
  return {
    campos: CAMPOS_IMPORTACION.map((c) => ({ k: c.k, t: c.t, obligatorio: !!c.obligatorio })), columnas: t.columnas, filaEncabezado: t.filaEncabezado, totalFilas: t.filas.length,
    separador: t.separador, muestra: t.filas.slice(0, 5).map((f) => t.columnas.map((_, i) => (f.celdas[i] || '').slice(0, 80))), mapeo, deGuardada
  };
}

/* ---- Mapeo ---- */

function validarMapeo_(ctx, m) {
  objeto_(m, 'Mapeo');
  const columnas = {};
  const usadas = {};
  const recibidas = objeto_(m.columnas, 'Columnas');
  CAMPOS_IMPORTACION.forEach((c) => {
    const v = texto_(recibidas[c.k], c.t, { max: 120 });
    if (!v) { if (c.obligatorio) fallo_('Indicá qué columna tiene: ' + c.t + '.'); return; }
    if (usadas['c' + v]) fallo_('La columna "' + v + '" está asignada a dos datos: ' + usadas['c' + v] + ' y ' + c.t + '.');
    usadas['c' + v] = c.t;
    columnas[c.k] = v;
  });
  if (!columnas.sku_o_codigo_barra && !columnas.descripcion) fallo_('Indicá qué columna tiene el código o la descripción del producto.');
  if (!columnas.precio_unitario && !columnas.importe_linea) fallo_('Indicá qué columna tiene el precio unitario o el importe del renglón.');
  const medio = (id, nombre) => (id === A_CUENTA ? id : elegir_(ctx, 'mediosPago', id, nombre).id);
  return {
    columnas, filaEncabezado: numero_(m.filaEncabezado, 'Fila de títulos', { min: 1, max: 50, decimales: 0 }),
    decimal: uno_(m.decimal, [',', '.'], 'Separador decimal'), ordenFecha: uno_(m.ordenFecha, ['DMA', 'MDA'], 'Formato de fecha'),
    descuentoTipo: uno_(m.descuentoTipo, ['IMPORTE', 'PORCENTAJE'], 'Tipo de descuento'), continuar: m.continuar === true, compararSku: m.compararSku !== false,
    canalId: m.canalId ? elegir_(ctx, 'canales', m.canalId, 'Canal de venta').id : null,
    medioDefecto: m.medioDefecto ? medio(m.medioDefecto, 'Medio de pago') : null,
    medios: lista_(m.medios || [], 'Medios de pago', 60).map((x) => ({ texto: clave_(texto_(objeto_(x, 'Medio').texto, 'Medio de pago', { obligatorio: true })), medioId: medio(x.medioId, 'Medio de pago') })),
    clientes: lista_(m.clientes || [], 'Clientes', 300).map((x) => ({
      texto: clave_(texto_(objeto_(x, 'Cliente').texto, 'Cliente', { obligatorio: true })),
      clienteId: x.clienteId === 'CREAR' ? 'CREAR' : (ctx.db.porId('Clientes', x.clienteId) || fallo_('Cliente inexistente.')).clienteId
    }))
  };
}

function sistemaDe_(datos) { return texto_(datos.sistema, 'Sistema de origen', { obligatorio: true, max: 60 }); }

function guardarMapeo_(ctx, datos) {
  const sistema = sistemaDe_(datos);
  const mapeo = validarMapeo_(ctx, datos.mapeo);
  mapeo.clientes = mapeo.clientes.filter((c) => c.clienteId !== 'CREAR'); // una vez creado se reconoce por su nombre
  const otras = ctx.config.importacion.plantillas.filter((p) => clave_(p.sistema) !== clave_(sistema));
  if (otras.length >= 20) fallo_('Hay demasiados sistemas guardados.');
  const antes = ctx.config.importacion.plantillas.find((p) => clave_(p.sistema) === clave_(sistema)) || null;
  const valor = JSON.stringify({ plantillas: otras.concat({ sistema, mapeo }) });
  if (valor.length > 45000) fallo_('El mapeo es demasiado grande para guardarlo.');
  ctx.tx.actualizar('Config', 'importacion', { valor, modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId });
  ctx.tx.auditar('MAPEO_IMPORTACION_GUARDADO', 'Config', 'importacion', antes, { sistema, mapeo });
  return { sistema };
}

/** Vincula un código o nombre externo con un producto. factor = unidades base que representa cada unidad del archivo. */
function vincularExterno_(ctx, datos) {
  const sistema = sistemaDe_(datos);
  const externo = texto_(datos.codigo, 'Código o nombre externo', { obligatorio: true, max: 200 });
  const unidad = clave_(texto_(datos.unidad, 'Unidad', { max: 60 })) || null;
  const p = ctx.db.porId('Productos', datos.productoId);
  if (!p || p.estado !== 'ACTIVO') fallo_('Elegí un producto activo.');
  const factor = numero_(datos.factor, 'Equivalencia', { obligatorio: true, mayorQue: 0, decimales: 6, max: 1e6 });
  const fila = { sistema_origen: sistema, codigo_o_nombre_externo: externo, producto_id: p.productoId, factor_conversion: factor, unidad_objetivo: p.unidadBase, unidad_externa: unidad, actualizado_en: ctx.ahora };
  const previo = ctx.db.filas('Alias_Productos_Externos').find((a) => claveAlias_(a.sistema_origen, a.codigo_o_nombre_externo, a.unidad_externa) === claveAlias_(sistema, externo, unidad));
  const antes = previo ? { producto_id: previo.producto_id, factor_conversion: previo.factor_conversion } : null;
  const id = previo ? previo.alias_id : nuevoId_('ali');
  if (previo) ctx.tx.actualizar('Alias_Productos_Externos', id, fila);
  else ctx.tx.insertar('Alias_Productos_Externos', Object.assign({ alias_id: id, empresa_id: ctx.empresaId }, fila));
  ctx.tx.auditar('ALIAS_VINCULADO', 'Producto', p.productoId, antes, fila);
  return { aliasId: id };
}

function claveAlias_(sistema, externo, unidad) { return clave_(sistema) + '|' + normalizar_(externo).replace(/\s+/g, ' ') + '|' + (unidad || ''); }

/* ---- Interpretación de valores: ante la duda se informa un error, nunca se adivina ---- */

function numeroCsv_(v, decimal) {
  let s = String(v).replace(/ars|\$|\s|\u00a0|%/gi, '').replace(/−/g, '-');
  if (/^\(.*\)$/.test(s)) s = '-' + s.slice(1, -1);
  if (/-$/.test(s)) s = '-' + s.slice(0, -1);
  const miles = decimal === ',' ? '\\.' : ',';
  const dec = decimal === ',' ? ',' : '\\.';
  if (!new RegExp('^[+-]?(\\d+|\\d{1,3}(' + miles + '\\d{3})+)?(' + dec + '\\d+)?$').test(s) || !/\d/.test(s)) return NaN;
  return Number(s.replace(new RegExp(miles, 'g'), '').replace(',', '.'));
}

/** Acepta día/mes/año o mes/día/año, año de dos dígitos, AAAA-MM-DD y AAAAMMDD, con o sin hora. Devuelve null si no es una fecha real. */
function fechaCsv_(v, orden) {
  const s = String(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s) || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  let a, me, d;
  if (m) [, a, me, d] = m;
  else {
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[,\s].*)?$/.exec(s);
    if (!m) return null;
    a = m[3].length === 2 ? '20' + m[3] : m[3];
    [d, me] = orden === 'MDA' ? [m[2], m[1]] : [m[1], m[2]];
  }
  const r = a + '-' + ('0' + me).slice(-2) + '-' + ('0' + d).slice(-2);
  const f = new Date(r + 'T00:00:00Z');
  return isNaN(f) || f.toISOString().slice(0, 10) !== r ? null : r;
}

const UNIDADES_EXTERNAS = {
  unidad: ['u', 'un', 'uni', 'unid', 'unidad', 'unidades', 'ud', 'uds', 'c u', 'pza', 'pieza', 'piezas'], kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogramo', 'kilogramos'],
  litro: ['l', 'lt', 'lts', 'litro', 'litros'], g: ['g', 'gr', 'grs', 'gramo', 'gramos'], ml: ['ml', 'cc', 'mililitro', 'mililitros']
};

/** Unidades base que representa la unidad del archivo, o null si no se puede saber. */
function factorUnidad_(ctx, p, unidad, presentaciones) {
  const base = ctx.config.unidades.find((u) => u.id === p.unidadBase);
  const u = clave_(unidad);
  if (!u || u === clave_(p.unidadBase) || (base && u === clave_(base.nombre))) return { factor: 1, pres: null };
  const pres = (presentaciones[p.productoId] || []).find((x) => clave_(x.nombre) === u);
  if (pres) return { factor: pres.factor, pres };
  const tipo = Object.keys(UNIDADES_EXTERNAS).find((k) => UNIDADES_EXTERNAS[k].indexOf(u) >= 0);
  if (tipo && tipo === p.unidadBase) return { factor: 1, pres: null };
  if ((tipo === 'g' && p.unidadBase === 'kg') || (tipo === 'ml' && p.unidadBase === 'litro')) return { factor: 0.001, pres: null };
  if ((tipo === 'kg' && p.unidadBase === 'unidad') || (tipo === 'unidad' && p.unidadBase === 'kg')) {
    const factor = equivalencia_(p.unidadBase, p.kgPorUnidad);
    if (factor) return { factor, pres: null };
  }
  return null;
}

/** Orden: SKU, código de barras o equivalencia, alias guardado. Lo que no se resuelve queda pendiente para vincular o crear. */
function resolutor_(ctx, sistema, mapeo) {
  const skus = new Map(), codigos = new Map(), alias = new Map(), presentaciones = {}, nombres = new Map();
  const activos = ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO');
  activos.forEach((p) => {
    if (p.sku !== null) skus.set(normalizar_(p.sku), p);
    nombres.set(clave_(p.nombre), p); nombres.set(clave_(p.nombre + ' ' + (p.marca || '')), p);
  });
  ctx.db.filas('CodigosBarras').forEach((c) => { if (c.estado === 'ACTIVO') codigos.set(String(c.codigo), c); });
  ctx.db.filas('Presentaciones').forEach((x) => { if (x.estado === 'ACTIVO') (presentaciones[x.productoId] = presentaciones[x.productoId] || []).push(x); });
  ctx.db.filas('Alias_Productos_Externos').forEach((a) => { alias.set(claveAlias_(a.sistema_origen, a.codigo_o_nombre_externo, a.unidad_externa), a); });
  const activo = (id) => { const p = ctx.db.porId('Productos', id); return p && p.estado === 'ACTIVO' ? p : null; };
  return (codigo, descripcion, unidad) => {
    const externo = codigo || descripcion;
    let p = null, factor = null, pres = null, via = null;
    if (codigo && mapeo.compararSku) {
      p = skus.get(normalizar_(codigo)) || null;
      if (p) via = 'SKU';
    }
    if (!p && codigo) {
      const c = codigos.get(codigoNormal_(codigo));
      p = c ? activo(c.productoId) : null;
      if (p) {
        via = 'CODIGO';
        pres = (presentaciones[p.productoId] || []).find((x) => x.presentacionId === c.presentacionId) || null;
        // El código ya dice cuánto representa: la unidad del archivo solo decide si es la unidad base.
        const f = redondear_((pres ? pres.factor : 1) * (c.cantidad || 1), 6);
        if (f !== 1) factor = f;
      }
    }
    if (p && factor === null) {
      const u = factorUnidad_(ctx, p, unidad, presentaciones);
      if (u) { factor = u.factor; pres = u.pres; }
    }
    if (!p || factor === null) {
      const a = alias.get(claveAlias_(sistema, externo, clave_(unidad)));
      const q = a ? activo(a.producto_id) : null;
      if (q && q.unidadBase === a.unidad_objetivo) return { p: q, factor: a.factor_conversion, pres: null, via: 'ALIAS' };
    }
    if (p && factor !== null) return { p, factor, pres, via };
    const sugerido = p || nombres.get(clave_(descripcion)) || null;
    const parecida = sugerido && unidad && (presentaciones[sugerido.productoId] || []).filter((x) => clave_(x.nombre).indexOf(clave_(unidad)) === 0);
    return {
      motivo: p ? 'No se sabe cuántas unidades de ' + p.nombre + ' trae "' + unidad + '".' : /^\d[.,]\d+e\+?\d+$/i.test(codigo) ? 'Excel convirtió el código a notación científica: exportá esa columna como texto.' : 'El producto no está vinculado.',
      sugerido: sugerido ? sugerido.productoId : null, factorSugerido: parecida && parecida.length === 1 ? parecida[0].factor : sugerido && factorUnidad_(ctx, sugerido, unidad, presentaciones) ? factorUnidad_(ctx, sugerido, unidad, presentaciones).factor : null
    };
  };
}

/* ---- Plan: lo que se importaría. No escribe nada; lo usan la vista previa y la aplicación ---- */

function planImportacion_(ctx, datos) {
  const sistema = sistemaDe_(datos);
  const mapeo = validarMapeo_(ctx, datos.mapeo);
  const solo = datos.soloRegistro === true;
  const t = tabular_(datos.texto, mapeo.filaEncabezado);
  const col = {};
  Object.keys(mapeo.columnas).forEach((k) => {
    col[k] = t.columnas.indexOf(mapeo.columnas[k]);
    if (col[k] < 0) fallo_('El archivo no tiene la columna "' + mapeo.columnas[k] + '".');
  });
  const resolver = resolutor_(ctx, sistema, mapeo);
  const pend = { productos: new Map(), medios: new Map(), clientes: new Map() };
  const grupos = new Map();
  const repetidas = new Map();
  let previa = null;

  // 1. Filas a comprobantes
  t.filas.forEach((f) => {
    const x = {};
    Object.keys(col).forEach((k) => { x[k] = (f.celdas[col[k]] || '').replace(/^'/, '').slice(0, 200); });
    if (Object.keys(x).every((k) => !x[k])) return;
    if (mapeo.continuar && previa && !x.fecha && !x.comprobante_externo) {
      ['fecha', 'tipo_comprobante', 'punto_venta', 'comprobante_externo', 'cliente_opcional', 'medio_pago', 'cae'].forEach((k) => { if (k in x && !x[k]) x[k] = previa[k]; });
    }
    previa = x;
    const numero = [x.tipo_comprobante, [x.punto_venta, x.comprobante_externo].filter(Boolean).join('-')].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const conNumero = !!x.comprobante_externo;
    const clave = conNumero ? 'C' + normalizar_(numero) : 'F' + f.n;
    const c = grupos.get(clave) || { numero: conNumero ? numero : null, filas: [], lineas: [], motivos: [], fechaTexto: x.fecha, cliente: x.cliente_opcional || null, cae: /^\d{14}$/.test(x.cae || '') ? x.cae : null };
    if (!grupos.has(clave)) {
      grupos.set(clave, c);
      c.fecha = fechaCsv_(x.fecha, mapeo.ordenFecha);
      if (!c.fecha) c.motivos.push('Fila ' + f.n + ': fecha inválida "' + x.fecha + '".');
      else if (c.fecha > ctx.hoy) c.motivos.push('Fila ' + f.n + ': la fecha ' + x.fecha + ' es futura.');
      if (/nota de cred|^n ?c\b/.test(clave_(x.tipo_comprobante)) || /nota de cred|^nc\b/.test(clave_(x.comprobante_externo))) c.motivos.push('Es una nota de crédito: no se importa como venta.');
    } else if (x.fecha !== c.fechaTexto || (x.cliente_opcional && c.cliente && clave_(x.cliente_opcional) !== clave_(c.cliente))) {
      c.motivos.push('Fila ' + f.n + ': el mismo número aparece con otra fecha o cliente. Asigná también el tipo de comprobante o el punto de venta.');
    }
    c.filas.push(f.n);
    c.lineas.push(lineaImportada_(f.n, x, mapeo, c.motivos));
  });
  if (!grupos.size) fallo_('El archivo no tiene ventas.');

  // 2. Ya importadas. Las de un lote anulado se pueden volver a importar; una venta anulada suelta, no.
  const lotes = {};
  ctx.db.filas('Importaciones_Ventas').forEach((l) => { lotes[l.lote_id] = l; });
  const previas = new Map();
  const parecidas = new Map();
  const huellaVisible = (sistemaV, fecha, cent) => clave_(sistemaV) + '|' + fecha + '|' + cent;
  ctx.db.filas('Ventas').forEach((v) => {
    if (v.hash_importacion && !(v.estado === 'ANULADA' && lotes[v.lote_importacion_id] && lotes[v.lote_importacion_id].estado === 'ANULADA')) {
      previas.set(v.hash_importacion, v);
      if (v.comprobante_externo) { const k = huellaVisible(v.sistema_origen, v.fecha, cent_(v.total)); parecidas.set(k, (parecidas.get(k) || []).concat(v)); }
    }
  });

  const comprobantes = Array.from(grupos.values());
  comprobantes.forEach((c) => {
    const suma = (k) => c.lineas.reduce((a, l) => a + l[k], 0);
    c.bruto = suma('bruto'); c.dto = suma('dto'); c.total = suma('neto');
    let huella = c.numero ? 'C|' + normalizar_(c.numero) : 'F|' + JSON.stringify([c.fecha || c.fechaTexto, clave_(c.cliente)].concat(c.lineas.map((l) => [normalizar_(l.codigo), clave_(l.descripcion), l.cantidad, clave_(l.unidad), l.neto, clave_(l.medio)])));
    if (!c.numero) {
      // Dos filas idénticas en el mismo archivo son dos ventas; al reimportarlo vuelven a dar las mismas huellas.
      const veces = (repetidas.get(huella) || 0) + 1;
      repetidas.set(huella, veces);
      huella += '|' + veces;
    }
    c.hash = sha256_(clave_(sistema) + '|' + huella);
    // Si cambió el mapeo (se sumó el tipo o el punto de venta), el número se escribe distinto pero es el mismo comprobante.
    const termina = (a, b) => a === b || a.slice(-b.length - 1) === '-' + b || a.slice(-b.length - 1) === ' ' + b;
    const ya = previas.get(c.hash) || (c.numero && (parecidas.get(huellaVisible(sistema, c.fecha, c.total)) || []).find((v) => {
      const a = normalizar_(v.comprobante_externo), b = normalizar_(c.numero);
      return termina(a, b) || termina(b, a);
    }));
    if (ya) {
      c.estado = 'DUPLICADA';
      c.motivos = [(ya.estado === 'ANULADA' ? 'Ya importada y anulada' : 'Ya importada') + ' como venta N.º ' + ya.numero + (cent_(ya.total) !== c.total ? ', con otro total: ' + moneda_(ya.total) : '') + '.'];
      return;
    }
    const falta = completarComprobante_(ctx, c, mapeo, solo, resolver, pend);
    c.estado = c.motivos.length ? 'ERROR' : falta ? 'PENDIENTE' : 'NUEVA';
  });

  const de = (estado) => comprobantes.filter((c) => c.estado === estado);
  const nuevas = de('NUEVA').sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.filas[0] - b.filas[0]));
  const hash = sha256_(datos.texto);
  const plan = {
    sistema, mapeo, solo, hash, nombre: texto_(datos.nombreArchivo, 'Nombre del archivo', { max: 200 }) || 'Texto pegado', filas: t.filas.length, comprobantes, nuevas,
    duplicadas: de('DUPLICADA').length, conError: de('ERROR').length + de('PENDIENTE').length, total: nuevas.reduce((a, c) => a + c.total, 0), pend
  };
  plan.avisos = avisosImportacion_(ctx, plan, lotes);
  return plan;
}

function lineaImportada_(n, x, mapeo, motivos) {
  const num = (k) => (x[k] ? numeroCsv_(x[k], mapeo.decimal) : null);
  const l = { fila: n, codigo: x.sku_o_codigo_barra || '', descripcion: x.descripcion || '', unidad: x.unidad || '', medio: x.medio_pago || '', cantidad: num('cantidad'), precio: num('precio_unitario'), bruto: 0, dto: 0, neto: 0 };
  const mal = (m) => { motivos.push('Fila ' + n + ': ' + m); return l; };
  if (!l.codigo && !l.descripcion) return mal('falta el producto.');
  const importe = num('importe_linea');
  const dto = num('descuento') || 0;
  const ilegible = [['cantidad', l.cantidad], ['precio_unitario', l.precio], ['importe_linea', importe], ['descuento', dto]].find((p) => Number.isNaN(p[1]));
  if (Number.isNaN(num('descuento')) || ilegible) { const k = ilegible ? ilegible[0] : 'descuento'; return mal(CAMPOS_IMPORTACION.find((c) => c.k === k).t.toLowerCase() + ' ilegible "' + x[k] + '". Revisá el separador decimal.'); }
  if (l.cantidad === null) return mal('falta la cantidad.');
  if (l.cantidad < 0 || l.precio < 0 || importe < 0) return mal('tiene valores negativos. Las devoluciones no se importan como ventas.');
  if (!l.cantidad || l.cantidad > 1e6) return mal('la cantidad debe ser mayor que cero.');
  if (redondear_(l.cantidad, 3) !== l.cantidad) return mal('la cantidad tiene más de tres decimales.');
  if (l.precio === null && importe === null) return mal('falta el precio.');
  if (Math.max(l.precio || 0, importe || 0) > 1e10) return mal('el importe supera el máximo permitido.');
  const porc = mapeo.descuentoTipo === 'PORCENTAJE' || /%/.test(x.descuento || '');
  const d = Math.abs(dto); // algunos sistemas informan el descuento en negativo
  if (porc && d > 100) return mal('el descuento supera el 100 %.');
  const porPrecio = l.precio === null ? null : Math.round(redondear_(cent_(1) * l.precio * l.cantidad, 4));
  if (importe !== null) {
    // Manda el importe del renglón; el descuento explica la diferencia con el precio.
    l.neto = cent_(importe);
    l.bruto = porc && d < 100 ? Math.round(l.neto / (1 - d / 100)) : l.neto + (porc ? 0 : cent_(d));
    if (!d && porPrecio !== null && porPrecio > l.neto) l.bruto = porPrecio;
  } else {
    l.bruto = porPrecio;
    l.neto = l.bruto - (porc ? Math.round((l.bruto * d) / 100) : cent_(d));
    if (l.neto < 0) return mal('el descuento supera el importe.');
  }
  l.dto = l.bruto - l.neto;
  l.precio = redondear_(pesos_(l.bruto) / l.cantidad, 4);
  return l;
}

/** Producto, medio de pago y cliente. Devuelve true si falta alguna definición de la persona que importa. */
function completarComprobante_(ctx, c, mapeo, solo, resolver, pend) {
  let falta = false;
  const anotar = (mapa, clave, valor) => { const x = mapa.get(clave) || Object.assign({ veces: 0 }, valor); x.veces++; mapa.set(clave, x); falta = true; };
  c.lineas.forEach((l) => {
    if (!l.codigo && !l.descripcion) return;
    const r = resolver(l.codigo, l.descripcion, l.unidad);
    if (!r.p) {
      const externo = l.codigo || l.descripcion;
      if (!l.motivo) l.motivo = r.motivo;
      anotar(pend.productos, claveAlias_('', externo, clave_(l.unidad)), { codigo: externo, descripcion: l.descripcion, unidad: l.unidad || null, motivo: r.motivo, sugerido: r.sugerido, factorSugerido: r.factorSugerido });
      return;
    }
    Object.assign(l, r);
    l.cantidadBase = redondear_(l.cantidad * r.factor, 3);
    if (!l.cantidadBase) c.motivos.push('Fila ' + l.fila + ': la cantidad es demasiado chica.');
  });

  const buscado = clave_(c.cliente);
  const elegido = mapeo.clientes.find((x) => x.texto === buscado);
  const mismos = buscado ? ctx.db.filas('Clientes').filter((x) => x.estado === 'ACTIVO' && clave_(x.nombre) === buscado) : [];
  if (elegido && elegido.clienteId !== 'CREAR') c.clienteId = elegido.clienteId;
  else if (mismos.length === 1) c.clienteId = mismos[0].clienteId;
  else c.clienteId = null;

  c.pagos = {}; c.pendiente = 0;
  if (solo) return falta;
  c.lineas.forEach((l) => {
    const texto = clave_(l.medio);
    const de = mapeo.medios.find((m) => m.texto === texto);
    const propio = ctx.config.mediosPago.find((m) => m.activo && (clave_(m.nombre) === texto || clave_(m.id) === texto));
    const medio = !texto ? mapeo.medioDefecto : de ? de.medioId : propio ? propio.id : ['cuenta corriente', 'cta cte', 'cta corriente', 'a cuenta'].indexOf(texto) >= 0 ? A_CUENTA : null;
    if (!medio) { anotar(pend.medios, texto, { texto: l.medio }); return; }
    if (medio === A_CUENTA) c.pendiente += l.neto; else c.pagos[medio] = (c.pagos[medio] || 0) + l.neto;
  });
  if (c.pendiente && !c.clienteId) {
    if (!buscado) c.motivos.push('Es a cuenta corriente y no dice el cliente.');
    else if (elegido) c.crearCliente = c.cliente;
    else anotar(pend.clientes, buscado, { texto: c.cliente });
  }
  return falta;
}

function avisosImportacion_(ctx, plan, lotes) {
  const avisos = [];
  const otro = Object.keys(lotes).map((k) => lotes[k]).find((l) => l.hash_archivo === plan.hash && (l.estado === 'APLICADA' || l.estado === 'PARCIAL') && l.importadas && (clave_(l.sistema_origen) !== clave_(plan.sistema) || plan.nuevas.length > l.con_error));
  if (otro && plan.nuevas.length) avisos.push({ tipo: 'ARCHIVO_REPETIDO', mensaje: 'Este mismo archivo ya se importó como "' + otro.sistema_origen + '" y ahora figuran ' + plan.nuevas.length + ' ventas nuevas. Si cambiaste el nombre del sistema o las columnas, entrarían dos veces.' });
  if (plan.conError) avisos.push({ tipo: 'IMPORTACION_PARCIAL', mensaje: plan.conError === 1 ? 'Hay 1 comprobante con errores o sin resolver que no se importará.' : 'Hay ' + plan.conError + ' comprobantes con errores o sin resolver que no se importarán.' });
  if (plan.solo) return avisos;
  const salida = new Map(), deudas = new Map();
  plan.nuevas.forEach((c) => {
    c.lineas.forEach((l) => salida.set(l.p.productoId, redondear_((salida.get(l.p.productoId) || 0) + l.cantidadBase, 3)));
    if (c.pendiente && c.clienteId) deudas.set(c.clienteId, (deudas.get(c.clienteId) || 0) + c.pendiente);
  });
  const cortos = [];
  salida.forEach((n, id) => { const s = (ctx.db.porId('Stock', id) || { cantidad: 0 }).cantidad; if (n > s) cortos.push(ctx.db.porId('Productos', id).nombre + ' (hay ' + s + ', salen ' + n + ')'); });
  if (cortos.length) avisos.push({ tipo: 'STOCK_INSUFICIENTE', mensaje: 'Stock insuficiente: ' + cortos.slice(0, 8).join('; ') + (cortos.length > 8 ? '; y ' + (cortos.length - 8) + ' más' : '') + '. El stock quedará negativo.' });
  const pasados = [];
  deudas.forEach((importe, id) => {
    const cl = ctx.db.porId('Clientes', id);
    const futuro = cent_(saldoCliente_(ctx, id)) + importe;
    if (cl.limiteCredito !== null && futuro > cent_(cl.limiteCredito)) pasados.push(cl.nombre + ' (deberá ' + moneda_(pesos_(futuro)) + ', límite ' + moneda_(cl.limiteCredito) + ')');
  });
  if (pasados.length) avisos.push({ tipo: 'LIMITE_CREDITO', mensaje: 'Superan su límite de crédito: ' + pasados.slice(0, 8).join('; ') + (pasados.length > 8 ? '; y ' + (pasados.length - 8) + ' más' : '') + '.' });
  return avisos;
}

/** [filas, comprobante, estado, motivo] de lo que no se importó, para el reporte. Se recorta para entrar en una celda. */
function detalleOmitidas_(plan) {
  const l = plan.comprobantes.filter((c) => c.estado !== 'NUEVA').map((c) => [c.filas[0] + (c.filas.length > 1 ? ' a ' + c.filas[c.filas.length - 1] : ''), c.numero || '', c.estado === 'DUPLICADA' ? 'DUPLICADA' : 'ERROR', motivoDe_(c).slice(0, 300)]);
  let n = l.length;
  while (JSON.stringify(l.slice(0, n)).length > 40000) n = Math.floor(n * 0.9);
  return JSON.stringify(n < l.length ? l.slice(0, n).concat([['', '', 'ERROR', 'Y ' + (l.length - n) + ' comprobantes más.']]) : l);
}

function motivoDe_(c) {
  if (c.motivos.length) return c.motivos.join(' ');
  if (c.estado !== 'PENDIENTE') return '';
  const p = c.lineas.filter((l) => l.motivo).map((l) => 'Fila ' + l.fila + ': ' + (l.codigo || l.descripcion) + '. ' + l.motivo);
  return p.length ? p.join(' ') : 'Falta definir el medio de pago o el cliente.';
}

/** Reutiliza la vista previa del mismo archivo y sistema, para no dejar una fila por cada revisión. */
function anotarImportacion_(ctx, tx, plan, estado) {
  const previo = tx.db.filas('Importaciones_Ventas').find((l) => l.estado === 'PREVISUALIZADA' && l.hash_archivo === plan.hash && clave_(l.sistema_origen) === clave_(plan.sistema));
  const fila = {
    fecha_hora: ctx.ahora, usuario: ctx.membresia.nombre, nombre_archivo: plan.nombre, hash_archivo: plan.hash, total_filas: plan.filas, importadas: estado === 'PREVISUALIZADA' ? 0 : plan.nuevas.length,
    omitidas_duplicadas: plan.duplicadas, con_error: plan.conError, estado, sistema_origen: plan.sistema, solo_registro: plan.solo, importe_total: estado === 'PREVISUALIZADA' ? 0 : pesos_(plan.total), detalle_filas: detalleOmitidas_(plan),
    observaciones: estado === 'PREVISUALIZADA' ? 'Vista previa: ' + plan.nuevas.length + ' ventas listas. No se importó nada.' : plan.solo ? 'Solo registro: no movió stock, caja ni cuentas corrientes.' : null
  };
  if (previo) { tx.actualizar('Importaciones_Ventas', previo.lote_id, fila); return previo.lote_id; }
  const loteId = nuevoId_('imp');
  tx.insertar('Importaciones_Ventas', Object.assign({ lote_id: loteId, empresa_id: ctx.empresaId }, fila));
  return loteId;
}

function previsualizarImportacion_(ctx, datos) {
  const plan = planImportacion_(ctx, datos);
  // Lo único que escribe es la constancia de la revisión: ni ventas, ni stock, ni dinero.
  const loteId = conBloqueo_(() => {
    const tx = txSistema_(ctx, new Db(ctx.db.spreadsheetId, TABLAS_EMPRESA), 'importacion.previsualizar');
    tx.meta.empresaId = ctx.empresaId;
    const id = anotarImportacion_(ctx, tx, plan, 'PREVISUALIZADA');
    tx.auditar('IMPORTACION_PREVISUALIZADA', 'Importacion', id, null, { archivo: plan.nombre, sistema: plan.sistema, nuevas: plan.nuevas.length, duplicadas: plan.duplicadas, conError: plan.conError });
    tx.confirmar({});
    return id;
  });
  const lista = (m) => Array.from(m.values()).sort((a, b) => b.veces - a.veces);
  return {
    loteId, sistema: plan.sistema, soloRegistro: plan.solo, avisos: plan.avisos,
    resumen: { filas: plan.filas, nuevas: plan.nuevas.length, duplicadas: plan.duplicadas, conError: plan.conError, total: pesos_(plan.total), sinNumero: plan.comprobantes.filter((c) => !c.numero).length },
    pendientes: { productos: lista(plan.pend.productos), medios: lista(plan.pend.medios), clientes: lista(plan.pend.clientes) },
    comprobantes: plan.comprobantes.map((c) => ({
      filas: c.filas, numero: c.numero, fecha: c.fecha, fechaTexto: c.fechaTexto, cliente: c.cliente, total: pesos_(c.total), estado: c.estado, motivo: motivoDe_(c),
      lineas: c.lineas.map((l) => ({
        fila: l.fila, codigo: l.codigo, descripcion: l.descripcion, medio: l.medio, unidad: l.unidad, cantidad: l.cantidad, neto: pesos_(l.neto), via: l.via || null, motivo: l.motivo || null,
        productoId: l.p ? l.p.productoId : null, producto: l.p ? l.p.nombre : null, cantidadBase: l.cantidadBase || null, unidadBase: l.p ? l.p.unidadBase : null, factor: l.factor || null
      }))
    }))
  };
}

/* ---- Aplicación y anulación del lote ---- */

function aplicarImportacion_(ctx, datos) {
  const plan = planImportacion_(ctx, datos);
  if (!plan.nuevas.length && !plan.duplicadas) fallo_('No hay ventas listas para importar.');
  if (plan.nuevas.length) pedirConfirmacion_(datos, plan.avisos);
  const loteId = anotarImportacion_(ctx, ctx.tx, plan, plan.conError ? 'PARCIAL' : 'APLICADA');
  const canal = plan.mapeo.canalId || ctx.config.canales.find((c) => c.activo).id;
  const creados = {};
  const numeros = plan.nuevas.map((c) => {
    // Los movimientos llevan la fecha del comprobante; fechaHora conserva el momento real de la importación.
    const cx = Object.create(ctx);
    cx.hoy = c.fecha;
    if (c.crearCliente) {
      const k = clave_(c.crearCliente);
      if (!creados[k]) { exigir_(ctx, 'clientes.editar'); creados[k] = guardarCliente_(ctx, { nombre: c.crearCliente.slice(0, 120) }).clienteId; }
      c.clienteId = creados[k];
    }
    return grabarVentaImportada_(cx, c, plan, loteId, canal);
  });
  const r = {
    loteId, importadas: numeros.length, omitidas: plan.duplicadas, conError: plan.conError, total: pesos_(plan.total),
    desde: numeros.length ? numeros[0] : null, hasta: numeros.length ? numeros[numeros.length - 1] : null
  };
  ctx.tx.auditar('VENTAS_IMPORTADAS', 'Importacion', loteId, null, Object.assign({ lote_importacion_id: loteId, archivo: plan.nombre, hash_archivo: plan.hash, sistema: plan.sistema, soloRegistro: plan.solo, avisosAceptados: plan.avisos.map((a) => a.tipo) }, r));
  return r;
}

function grabarVentaImportada_(ctx, c, plan, loteId, canalId) {
  const ventaId = nuevoId_('ven');
  const numero = siguienteNumero_(ctx, 'venta');
  const cliente = c.clienteId ? ctx.db.porId('Clientes', c.clienteId) : null;
  const pagos = Object.keys(c.pagos).filter((m) => c.pagos[m]).map((m) => ({ medioId: m, importe: pesos_(c.pagos[m]) }));
  ctx.tx.insertar('Ventas', {
    ventaId, numero, fecha: c.fecha, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: ctx.membresia.nombre, canalId, entrega: 'RETIRO',
    clienteId: c.clienteId, clienteNombre: cliente ? cliente.nombre : (c.cliente || 'Consumidor ocasional').slice(0, 120), bruto: pesos_(c.bruto), descuentoLineas: pesos_(c.dto), descuentoGlobalPorc: 0,
    descuentoGlobal: 0, total: pesos_(c.total), cobrado: pesos_(pagos.reduce((a, p) => a + cent_(p.importe), 0)), pendiente: pesos_(c.pendiente), estado: 'CONFIRMADA', opId: ctx.tx.meta.opId,
    origen: 'EXTERNO_CSV', comprobante_externo: c.numero, sistema_origen: plan.sistema, hash_importacion: c.hash, lote_importacion_id: loteId,
    estado_fiscal: c.cae ? 'FACTURADO' : 'NO_FISCAL', cae_o_comprobante_fiscal: c.cae, reintentos_fiscales: 0, solo_registro: plan.solo
  });
  c.lineas.forEach((l, i) => {
    const base = ctx.config.unidades.find((u) => u.id === l.p.unidadBase);
    const nombre = l.pres ? l.pres.nombre : l.unidad || (base ? base.nombre : l.p.unidadBase);
    ctx.tx.insertar('VentasDetalle', {
      detalleId: nuevoId_('vde'), ventaId, linea: i + 1, productoId: l.p.productoId, sku: l.p.sku, productoNombre: l.p.nombre, presentacionId: l.pres ? l.pres.presentacionId : null, presentacionNombre: nombre,
      factor: l.factor, cantidad: l.cantidad, cantidadBase: l.cantidadBase, precioBase: l.precio, descuentoTipo: l.dto ? 'IMPORTE' : null, descuentoValor: l.dto ? pesos_(l.dto) : null,
      descuentoLinea: pesos_(l.dto), descuentoGlobal: 0, neto: pesos_(l.neto), precioFinal: redondear_(pesos_(l.neto) / l.cantidad, 4), costoUnitario: l.p.costo
    });
    if (!plan.solo) moverStock_(ctx, { producto: l.p, tipo: 'VENTA', cantidad: -l.cantidad, unidad: nombre, factor: l.factor, cantidadBase: -l.cantidadBase, refTipo: 'VENTA', refId: ventaId });
  });
  if (!plan.solo) {
    registrarPagos_(ctx, pagos, 'VENTA', ventaId, 'COBRO_VENTA', 'Venta ' + numero + (c.numero ? ' · ' + c.numero : ''));
    if (c.pendiente) moverCuenta_(ctx, c.clienteId, 'CARGO', pesos_(c.pendiente), 'VENTA', ventaId);
  }
  return numero;
}

/** Deshace el lote completo con movimientos compensatorios. Ninguna fila se borra. */
function anularImportacion_(ctx, datos) {
  exigir_(ctx, 'ventas.anular');
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const lote = ctx.db.porId('Importaciones_Ventas', datos.id);
  if (!lote || lote.estado === 'PREVISUALIZADA') throw new ErrorApp('NO_ENCONTRADO', 'La importación no existe o nunca se aplicó.');
  if (lote.estado === 'ANULADA') throw new ErrorApp('YA_ANULADO', 'La importación ya estaba anulada.');
  const ventas = ctx.db.filas('Ventas').filter((v) => v.lote_importacion_id === lote.lote_id && v.estado === 'CONFIRMADA');
  const ids = {};
  ventas.forEach((v) => { ids[v.ventaId] = true; });
  const saldos = saldosCaja_(ctx);
  const salen = {};
  ctx.db.filas('MovDinero').forEach((m) => { if (m.refTipo === 'VENTA' && ids[m.refId]) salen[m.medioId] = (salen[m.medioId] || 0) + cent_(m.importe); });
  const nombres = nombresLista_(ctx, 'mediosPago');
  const cortos = Object.keys(salen).filter((m) => salen[m] > (saldos[m] || 0));
  if (cortos.length) {
    pedirConfirmacion_(datos, [{ tipo: 'SALDO_INSUFICIENTE', mensaje: cortos.map((m) => 'Al anular, ' + nombres[m] + ' quedará en ' + moneda_(pesos_((saldos[m] || 0) - salen[m])) + '.').join('\n') }]);
  }
  ventas.forEach((v) => {
    ctx.tx.actualizar('Ventas', v.ventaId, { estado: 'ANULADA', anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo });
    revertirVenta_(ctx, v, motivo);
  });
  const antes = lote.estado;
  ctx.tx.actualizar('Importaciones_Ventas', lote.lote_id, { estado: 'ANULADA', anulada_en: ctx.ahora, anulada_por: ctx.membresia.nombre, anulacion_motivo: motivo });
  ctx.tx.auditar('IMPORTACION_ANULADA', 'Importacion', lote.lote_id, { estado: antes }, { lote_importacion_id: lote.lote_id, estado: 'ANULADA', ventas: ventas.length, numeros: ventas.map((v) => v.numero) }, motivo);
  return { ventas: ventas.length };
}

/* ---- Historial y reporte ---- */

function listarImportaciones_(ctx, datos) {
  const r = paginar_(ctx.db.filas('Importaciones_Ventas').slice().sort((a, b) => (a.fecha_hora < b.fecha_hora ? 1 : -1)), datos);
  r.filas = r.filas.map((l) => { const x = Object.assign({}, l); delete x.detalle_filas; return x; });
  r.sistemas = ctx.config.importacion.plantillas.map((p) => p.sistema);
  return r;
}

function reporteImportacion_(ctx, datos) {
  const lote = ctx.db.porId('Importaciones_Ventas', datos.loteId);
  if (!lote) throw new ErrorApp('NO_ENCONTRADO', 'La importación no existe.');
  return {
    lote: Object.assign({}, lote, { detalle_filas: null }), omitidas: JSON.parse(lote.detalle_filas || '[]'),
    ventas: ctx.db.filas('Ventas').filter((v) => v.lote_importacion_id === lote.lote_id).map((v) => ({
      ventaId: v.ventaId, numero: v.numero, fecha: v.fecha, comprobante: v.comprobante_externo, cliente: v.clienteNombre, total: v.total, estado: v.estado
    }))
  };
}
