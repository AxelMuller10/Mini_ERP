/** Error esperado: su mensaje puede mostrarse al usuario. */
class ErrorApp extends Error {
  constructor(codigo, mensaje, detalle) {
    super(mensaje);
    this.codigo = codigo;
    this.detalle = detalle;
  }
}

function nuevoId_(prefijo) { return prefijo + '_' + Utilities.getUuid().replace(/-/g, ''); }

function secreto_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

function hex_(bytes) { return bytes.map((b) => ('0' + (b & 255).toString(16)).slice(-2)).join(''); }

function sha256_(texto) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8));
}

/* ---- Validación ---- */

function fallo_(mensaje) { throw new ErrorApp('DATO_INVALIDO', mensaje); }

function objeto_(v, nombre) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fallo_(nombre + ': formato inválido.');
  return v;
}

function lista_(v, nombre, max) {
  if (!Array.isArray(v)) fallo_(nombre + ': se esperaba una lista.');
  if (v.length > max) fallo_(nombre + ': máximo ' + max + ' elementos.');
  return v;
}

function texto_(v, nombre, opc) {
  const o = opc || {};
  if (v === null || v === undefined || v === '') {
    if (o.obligatorio) fallo_(nombre + ' es obligatorio.');
    return null;
  }
  if (typeof v !== 'string') fallo_(nombre + ': se esperaba texto.');
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!s && o.obligatorio) fallo_(nombre + ' es obligatorio.');
  if (s.length > (o.max || 200)) fallo_(nombre + ': máximo ' + (o.max || 200) + ' caracteres.');
  return s || null;
}

function numero_(v, nombre, opc) {
  const o = opc || {};
  if (v === null || v === undefined || v === '') {
    if (o.obligatorio) fallo_(nombre + ' es obligatorio.');
    return null;
  }
  if (typeof v !== 'number' || !isFinite(v)) fallo_(nombre + ': se esperaba un número.');
  const dec = o.decimales === undefined ? 2 : o.decimales;
  const r = redondear_(v, dec);
  if (Math.abs(r - v) > 1e-9 * Math.max(1, Math.abs(v))) fallo_(nombre + ': máximo ' + dec + ' decimales.');
  if (o.mayorQue !== undefined && !(r > o.mayorQue)) fallo_(nombre + ' debe ser mayor que ' + o.mayorQue + '.');
  if (o.min !== undefined && r < o.min) fallo_(nombre + ' no puede ser menor que ' + o.min + '.');
  if (r > (o.max === undefined ? 1e11 : o.max)) fallo_(nombre + ' supera el máximo permitido.');
  return r;
}

function importe_(v, nombre) { return numero_(v, nombre, { obligatorio: true, mayorQue: 0 }); }

function uno_(v, opciones, nombre) {
  if (opciones.indexOf(v) < 0) fallo_(nombre + ': valor no permitido.');
  return v;
}

function fechaValida_(v, nombre) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fallo_(nombre + ': fecha inválida.');
  const d = new Date(v + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== v) fallo_(nombre + ': fecha inválida.');
  return v;
}

function email_(v) {
  const s = texto_(v, 'Correo', { obligatorio: true, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fallo_('Correo: formato inválido.');
  return s;
}

/* ---- Números: el dinero se calcula en centavos enteros ---- */

function redondear_(n, dec) {
  const f = Math.pow(10, dec);
  return (Math.sign(n) * Math.round(Math.abs(n) * f + 1e-7)) / f || 0;
}
function cent_(pesos) { return Math.round(pesos * 100); }
function pesos_(cent) { return cent / 100; }
function moneda_(n) {
  const [e, d] = Math.abs(n).toFixed(2).split('.');
  return (n < 0 ? '-' : '') + '$ ' + e.replace(/\B(?=(\d{3})+$)/g, '.') + ',' + d;
}

/** Reparte totalCent en proporción a los pesos dados; la suma de las partes es exactamente totalCent. */
function repartir_(totalCent, bases) {
  const suma = bases.reduce((a, b) => a + b, 0);
  if (!suma || !totalCent) return bases.map(() => 0);
  const partes = bases.map((b, i) => {
    const exacto = (totalCent * b) / suma;
    return { i, piso: Math.floor(exacto), resto: exacto - Math.floor(exacto) };
  });
  let falta = totalCent - partes.reduce((a, p) => a + p.piso, 0);
  partes.slice().sort((a, b) => b.resto - a.resto || a.i - b.i).forEach((p) => { if (falta > 0) { p.piso++; falta--; } });
  return partes.map((p) => p.piso);
}

/** Un mismo código puede leerse como UPC-A (12 dígitos) o EAN-13 con cero adelante. Se comparte con el navegador. */
function codigoNormal_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return /^0\d{12}$/.test(s) ? s.slice(1) : s;
}

/**
 * Operar un producto por kg en unidades sueltas, o al revés. kg = peso de una unidad.
 * Devuelve cuántas unidades base representa 1 de la unidad alternativa, o null si no corresponde o falta el peso.
 */
function equivalencia_(unidadBase, kg) {
  if (!(kg > 0)) return null;
  return unidadBase === 'kg' ? kg : unidadBase === 'unidad' ? redondear_(1 / kg, 6) : null;
}

/* ---- Fechas comerciales (AAAA-MM-DD en la zona de la empresa) ---- */

function sumarDias_(fecha, dias) {
  const d = new Date(fecha + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function normalizar_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

function paginar_(filas, datos) {
  const pagina = numero_(datos.pagina, 'Página', { min: 1, decimales: 0 }) || 1;
  const tam = datos.todo === true ? 5000 : 50; // todo: exportaciones
  return { total: filas.length, pagina, paginas: Math.max(1, Math.ceil(filas.length / tam)), filas: filas.slice((pagina - 1) * tam, pagina * tam) };
}

function filtrarFechas_(filas, datos) {
  const desde = datos.desde ? fechaValida_(datos.desde, 'Desde') : null;
  const hasta = datos.hasta ? fechaValida_(datos.hasta, 'Hasta') : null;
  return filas.filter((f) => (!desde || f.fecha >= desde) && (!hasta || f.fecha <= hasta));
}
