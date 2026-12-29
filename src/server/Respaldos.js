/**
 * Respaldos. Cada uno es una copia completa de la planilla de la empresa (o de la central), verificada contra el original.
 * Se hacen con el bloqueo tomado, para que ninguna operación quede a mitad de camino en la copia.
 */
function accionesRespaldos_() {
  return {
    'plataforma.respaldos': { ambito: 'plataforma', fn: listarRespaldos_ },
    'plataforma.respaldar': { ambito: 'plataforma', fn: (c, d) => copiar_(c, d.empresaId ? String(d.empresaId) : null) },
    'plataforma.restaurar': { ambito: 'plataforma', escribe: true, base: 'central', fn: restaurar_ }
  };
}

/**
 * Para un activador diario (ver INSTALACION.md). Es pública porque los activadores no admiten funciones privadas; no devuelve nada y
 * hace a lo sumo un respaldo por planilla cada RESPALDO_DIAS (7 si no se define), así que llamarla de más no tiene efecto.
 */
function respaldar() {
  const inicio = Date.now();
  actualizarCentral_();
  const dias = Number(props_().getProperty('RESPALDO_DIAS')) || 7;
  const limite = new Date(inicio - dias * 86400000 + 3600000).toISOString();
  const db = dbCentral_();
  const hechos = db.filas('Respaldos').filter((r) => r.resultado === 'OK' && r.fechaHora > limite);
  const ctx = {
    ahora: new Date(inicio).toISOString(),
    usuario: db.filas('Usuarios').find(esPlataforma_) || { usuarioId: 'sistema', email: 'sistema' }
  };
  [null].concat(db.filas('Empresas').filter((e) => e.estado !== 'CREANDO').map((e) => e.empresaId)).forEach((id) => {
    // Lo que no entre en el tiempo permitido por Google queda para la ejecución siguiente.
    if (Date.now() - inicio > 240000 || hechos.some((r) => r.empresaId === id)) return;
    try { copiar_(ctx, id); } catch (e) { console.error('Respaldo de ' + (id || 'la central') + ': ' + e); }
  });
}

/** Cantidad de filas y huella del contenido de cada hoja. */
function huellaPlanilla_(ss, tablas) {
  const r = {};
  Object.keys(tablas).forEach((t) => {
    const hoja = ss.getSheetByName(t);
    if (!hoja) return; // planilla de una versión anterior, todavía sin esa hoja
    const v = hoja.getDataRange().getValues();
    r[t] = { filas: v.length - 1, huella: sha256_(JSON.stringify(v)) };
  });
  return r;
}

function copiar_(ctx, empresaId) { return conBloqueo_(() => copiarPlanilla_(ctx, empresaId, 'RUNO respaldo')); }

/** Quien llama ya tiene el bloqueo tomado. Deja constancia en Respaldos aunque falle. */
function copiarPlanilla_(ctx, empresaId, titulo) {
  const db = dbCentral_();
  const e = empresaId ? db.porId('Empresas', empresaId) : null;
  if (empresaId && (!e || !e.spreadsheetId)) throw new ErrorApp('NO_ENCONTRADO', 'La empresa no existe.');
  const tablas = e ? TABLAS_EMPRESA : TABLAS_CENTRAL;
  const origen = SpreadsheetApp.openById(e ? e.spreadsheetId : db.spreadsheetId);
  const nombre = titulo + ' · ' + (e ? e.nombre : 'Registro central') + ' · ' + ctx.ahora.slice(0, 16).replace('T', ' ') + ' UTC';
  let copiaId = null, detalle = null, filas = 0;
  try {
    const antes = huellaPlanilla_(origen, tablas);
    const copia = origen.copy(nombre);
    copiaId = copia.getId();
    const despues = huellaPlanilla_(copia, tablas);
    const distintas = Object.keys(antes).filter((t) => !despues[t] || antes[t].huella !== despues[t].huella);
    if (distintas.length) detalle = 'La copia difiere en ' + distintas.join(', ');
    filas = Object.keys(antes).reduce((a, t) => a + antes[t].filas, 0);
  } catch (err) {
    detalle = err instanceof ErrorApp ? err.message : 'No se pudo copiar la planilla.';
    console.error('Respaldo: ' + err);
  }
  const resultado = detalle ? 'ERROR' : 'OK';
  const tx = txSistema_(ctx, db, 'plataforma.respaldar');
  tx.meta.empresaId = empresaId;
  const respaldoId = nuevoId_('res');
  tx.insertar('Respaldos', { respaldoId, empresaId, nombre, spreadsheetId: copiaId, fechaHora: ctx.ahora, resultado, detalle, filas });
  tx.auditar('RESPALDO_' + resultado, 'Respaldo', respaldoId, null, { nombre, filas, detalle });
  tx.confirmar({});
  if (detalle) throw new ErrorApp('RESPALDO_FALLIDO', detalle);
  return { respaldoId, nombre, filas };
}

function listarRespaldos_() {
  const empresas = {};
  directorio_().empresas.forEach((e) => { empresas[e.empresaId] = e.nombre; });
  return dbCentral_().filas('Respaldos').slice(-100).reverse().map((r) => ({
    respaldoId: r.respaldoId, empresaId: r.empresaId, empresa: r.empresaId ? empresas[r.empresaId] : 'Registro central', fechaHora: r.fechaHora, resultado: r.resultado, detalle: r.detalle, filas: r.filas
  }));
}

/**
 * La empresa pasa a usar una copia nueva del respaldo. La planilla que estaba en uso no se toca ni se borra, y su identificador
 * queda en la auditoría: si la restauración fue un error, se puede volver atrás. El respaldo tampoco se modifica.
 */
function restaurar_(ctx, datos) {
  const db = ctx.tx.db;
  const r = db.porId('Respaldos', datos.respaldoId);
  if (!r || r.resultado !== 'OK' || !r.empresaId) throw new ErrorApp('NO_ENCONTRADO', 'Ese respaldo no se puede restaurar desde la aplicación.');
  const e = db.porId('Empresas', r.empresaId);
  const copia = SpreadsheetApp.openById(r.spreadsheetId).copy('RUNO · ' + e.nombre + ' (restaurada ' + ctx.ahora.slice(0, 10) + ')');
  asegurarEsquema_(copia, TABLAS_EMPRESA);
  SpreadsheetApp.flush();
  const problemas = verificarEsquema_(copia, TABLAS_EMPRESA);
  if (problemas.length) throw new ErrorApp('RESPALDO_FALLIDO', 'El respaldo tiene problemas y no se restauró: ' + problemas.slice(0, 5).join('; '));
  const dbCopia = new Db(copia.getId(), TABLAS_EMPRESA);
  const suma = {};
  dbCopia.filas('MovStock').forEach((m) => { suma[m.productoId] = redondear_((suma[m.productoId] || 0) + m.cantidadBase, 3); });
  const descuadres = dbCopia.filas('Stock').filter((s) => s.cantidad !== (suma[s.productoId] || 0)).length;
  const antes = e.spreadsheetId;
  revisarEstructura_(e.empresaId); // el respaldo puede ser de una versión anterior: se migra en la próxima solicitud
  ctx.tx.meta.empresaId = e.empresaId;
  ctx.tx.actualizar('Empresas', e.empresaId, { spreadsheetId: copia.getId(), modificadoEn: ctx.ahora });
  ctx.tx.auditar('EMPRESA_RESTAURADA', 'Empresa', e.empresaId, { spreadsheetId: antes }, { spreadsheetId: copia.getId(), respaldo: r.nombre });
  return { empresaId: e.empresaId, respaldo: r.nombre, descuadres };
}
