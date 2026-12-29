/**
 * Acceso a datos.
 *  - Lecturas: SpreadsheetApp, hoja completa en bloque, una vez por ejecución.
 *  - Escrituras: un único spreadsheets.batchUpdate por operación. La API lo aplica de forma atómica,
 *    así que la venta, sus pagos, el stock, la auditoría y la marca de idempotencia se graban todos o ninguno.
 *  - Los textos viajan como stringValue: Sheets nunca los interpreta como fórmula.
 */
class Db {
  constructor(spreadsheetId, tablas) {
    this.spreadsheetId = spreadsheetId;
    this.tablas = tablas;
    this.cache = {};
  }

  hoja(tabla) {
    if (!this.tablas[tabla]) throw new Error('Tabla desconocida: ' + tabla);
    if (!this.ss) this.ss = SpreadsheetApp.openById(this.spreadsheetId);
    const hoja = this.ss.getSheetByName(tabla);
    if (!hoja) throw new ErrorApp('ESQUEMA_INVALIDO', 'Falta la hoja ' + tabla + '. Un administrador de plataforma debe reparar la empresa.');
    return hoja;
  }

  /** Todas las filas como objetos. Celda vacía = null. */
  filas(tabla) {
    return this.cargar(tabla).filas;
  }

  cargar(tabla) {
    if (this.cache[tabla]) return this.cache[tabla];
    const valores = this.hoja(tabla).getDataRange().getValues();
    const cabecera = valores[0].map(String);
    const clave = this.tablas[tabla][0];
    this.tablas[tabla].forEach((c) => {
      if (cabecera.indexOf(c) < 0) throw new ErrorApp('ESQUEMA_INVALIDO', 'Falta la columna ' + c + ' en ' + tabla + '.');
    });
    const filas = [];
    const indice = new Map();
    for (let i = 1; i < valores.length; i++) {
      const obj = {};
      cabecera.forEach((c, j) => { if (c) obj[c] = valores[i][j] === '' ? null : valores[i][j]; });
      if (obj[clave] === null) continue;
      Object.defineProperty(obj, '_fila', { value: i + 1, enumerable: false });
      filas.push(obj);
      indice.set(String(obj[clave]), obj);
    }
    // Altas de la operación en curso anteriores a esta lectura.
    (this.tx ? this.tx.altas : []).filter((a) => a.tabla === tabla).forEach((a) => { filas.push(a.fila); indice.set(String(a.fila[clave]), a.fila); });
    return (this.cache[tabla] = { filas, indice, cabecera });
  }

  porId(tabla, id) {
    return (id && this.cargar(tabla).indice.get(String(id))) || null;
  }

  /** Cabecera real de la hoja sin leer los datos. */
  cabecera(tabla) {
    if (this.cache[tabla]) return this.cache[tabla].cabecera;
    const hoja = this.hoja(tabla);
    return hoja.getRange(1, 1, 1, hoja.getLastColumn()).getValues()[0].map(String);
  }

  /** Busca una operación previa leyendo solo la columna de identificadores. */
  operacion(opId) {
    const hoja = this.hoja('Operaciones');
    const n = hoja.getLastRow() - 1;
    if (n < 1) return null;
    const ids = hoja.getRange(2, 1, n, 1).getValues();
    for (let i = n - 1; i >= 0; i--) {
      if (String(ids[i][0]) === opId) {
        const cab = this.cabecera('Operaciones');
        const fila = hoja.getRange(i + 2, 1, 1, cab.length).getValues()[0];
        const op = {};
        cab.forEach((c, j) => { op[c] = fila[j]; });
        return op;
      }
    }
    return null;
  }
}

/** Unidad de trabajo: acumula cambios en memoria y los graba juntos en confirmar(). */
class Tx {
  constructor(db, meta) {
    this.db = db;
    db.tx = this;
    this.meta = meta; // { opId, accion, usuario, empresaId, huella, ahora }
    this.altas = [];
    this.cambios = new Map();
    this.auditorias = 0;
    this.directos = [];
  }

  /** Migraciones: completa celdas vacías, columna por columna, sin reescribir el resto de la fila. Cada valor es fijo o una función de la fila. */
  completarVacias(tabla, valores) {
    const cab = this.db.cabecera(tabla);
    Object.keys(valores).forEach((columna) => {
      let tramo = null;
      this.db.filas(tabla).filter((f) => f._fila && f[columna] === null).forEach((f) => {
        const valor = typeof valores[columna] === 'function' ? valores[columna](f) : valores[columna];
        if (valor === null || valor === undefined) return;
        f[columna] = valor;
        const celda = { values: [celdaApi_(valor)] };
        if (tramo && tramo.start.rowIndex + tramo.rows.length === f._fila - 1) { tramo.rows.push(celda); return; }
        tramo = { start: { sheetId: this.db.hoja(tabla).getSheetId(), rowIndex: f._fila - 1, columnIndex: cab.indexOf(columna) }, rows: [celda], fields: 'userEnteredValue' };
        this.directos.push({ updateCells: tramo });
      });
    });
  }

  insertar(tabla, obj) {
    const permitidas = this.db.tablas[tabla];
    Object.keys(obj).forEach((c) => { if (permitidas.indexOf(c) < 0) throw new Error('Columna desconocida ' + tabla + '.' + c); });
    const fila = Object.assign({}, obj);
    this.altas.push({ tabla, fila });
    const cache = this.db.cache[tabla];
    if (cache) {
      cache.filas.push(fila);
      cache.indice.set(String(fila[permitidas[0]]), fila);
    }
    return fila;
  }

  actualizar(tabla, id, cambios) {
    const fila = this.db.porId(tabla, id);
    if (!fila) throw new ErrorApp('NO_ENCONTRADO', 'El registro no existe.');
    Object.keys(cambios).forEach((c) => {
      if (this.db.tablas[tabla].indexOf(c) < 0) throw new Error('Columna desconocida ' + tabla + '.' + c);
    });
    Object.assign(fila, cambios);
    if (fila._fila) this.cambios.set(tabla + '|' + id, { tabla, fila });
    return fila;
  }

  auditar(accion, entidad, entidadId, antes, despues, motivo) {
    this.auditorias++;
    this.insertar('Auditoria', {
      auditoriaId: nuevoId_('aud'), fechaHora: this.meta.ahora, empresaId: this.meta.empresaId || null,
      usuarioId: this.meta.usuario.usuarioId, usuarioEmail: this.meta.usuario.email, accion, entidad,
      entidadId: String(entidadId), antes: jsonCelda_(antes), despues: jsonCelda_(despues), motivo: motivo || null,
      resultado: 'OK', opId: this.meta.opId
    });
  }

  confirmar(resultado) {
    if (!this.auditorias) throw new Error('Operación de escritura sin auditoría: ' + this.meta.accion);
    const json = JSON.stringify(resultado === undefined ? null : resultado);
    if (json.length > 45000) throw new Error('Resultado demasiado grande para registrar: ' + this.meta.accion);
    this.insertar('Operaciones', {
      opId: this.meta.opId, accion: this.meta.accion, usuarioId: this.meta.usuario.usuarioId, huella: this.meta.huella,
      resultado: json, fechaHora: this.meta.ahora
    });
    grabarLote_(this.db, this.pedidos(), this.meta.opId);
  }

  pedidos() {
    const pedidos = this.directos.slice();
    this.cambios.forEach(({ tabla, fila }) => {
      pedidos.push({
        updateCells: {
          start: { sheetId: this.db.hoja(tabla).getSheetId(), rowIndex: fila._fila - 1, columnIndex: 0 },
          rows: [filaApi_(this.db.cabecera(tabla), fila)], fields: 'userEnteredValue'
        }
      });
    });
    const porTabla = {};
    this.altas.forEach(({ tabla, fila }) => { (porTabla[tabla] = porTabla[tabla] || []).push(fila); });
    Object.keys(porTabla).forEach((tabla) => {
      const cab = this.db.cabecera(tabla);
      pedidos.push({
        appendCells: {
          sheetId: this.db.hoja(tabla).getSheetId(), rows: porTabla[tabla].map((f) => filaApi_(cab, f)), fields: 'userEnteredValue'
        }
      });
    });
    return pedidos;
  }
}

function filaApi_(cabecera, obj) {
  return { values: cabecera.map((c) => celdaApi_(obj[c])) };
}

function celdaApi_(v) {
  if (v === null || v === undefined || v === '') return {};
  if (typeof v === 'number') {
    if (!isFinite(v)) throw new Error('Número inválido');
    return { userEnteredValue: { numberValue: v } };
  }
  if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } };
  return { userEnteredValue: { stringValue: String(v) } };
}

/** Graba con reintento por cuota. Ante un error ambiguo consulta si la operación llegó a registrarse. */
function grabarLote_(db, requests, opId) {
  for (let intento = 0; ; intento++) {
    try {
      Sheets.Spreadsheets.batchUpdate({ requests }, db.spreadsheetId);
      SpreadsheetApp.flush(); // descarta lecturas en caché anteriores a la escritura por API
      return;
    } catch (e) {
      const mensaje = String(e && e.message);
      if (/429|quota|rate limit/i.test(mensaje)) {
        if (intento < 3) { Utilities.sleep(Math.pow(2, intento) * 1000 + Math.floor(Math.random() * 500)); continue; }
        throw new ErrorApp('OCUPADO', 'Google limitó temporalmente las escrituras. No se guardó nada; reintentá en un minuto.');
      }
      console.error('Error de escritura ' + opId + ': ' + mensaje);
      let grabada;
      try {
        const col = Sheets.Spreadsheets.Values.get(db.spreadsheetId, 'Operaciones!A:A').values || [];
        grabada = col.some((f) => f[0] === opId);
      } catch (e2) {
        throw new ErrorApp('RESULTADO_DESCONOCIDO', 'No se pudo confirmar si la operación quedó guardada. Reintentá: no se duplicará.');
      }
      if (grabada) return;
      throw new ErrorApp('ERROR_ESCRITURA', 'No se guardó la operación. Reintentá: no se duplicará.');
    }
  }
}

function jsonCelda_(v) {
  if (v === null || v === undefined) return null;
  const s = JSON.stringify(v);
  return s.length > 20000 ? s.slice(0, 20000) + '…[recortado]' : s;
}
