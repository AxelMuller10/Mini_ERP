/**
 * Funciones para ejecutar desde el editor de Apps Script. Son globales sin "_" para que el editor las muestre,
 * por eso cada una verifica que quien la ejecuta sea el dueño del script.
 */
function exigirDueno_() {
  const activo = Session.getActiveUser().getEmail();
  if (!activo || activo !== Session.getEffectiveUser().getEmail()) throw new Error('Solo el dueño del script puede ejecutar esta función.');
  return activo.toLowerCase();
}

/** Crea la planilla central y registra al dueño; en una instalación existente, actualiza la estructura. Se puede repetir sin duplicar nada. */
function instalar() {
  const email = exigirDueno_();
  const central = instalarCentral_(email);
  // Al actualizar de versión, completa también la estructura de cada empresa. No toca los datos cargados.
  const ctx = { ahora: new Date().toISOString(), usuario: dbCentral_().filas('Usuarios').find((u) => u.email === email) };
  const empresas = dbCentral_().filas('Empresas').map((e) => {
    const r = completarEmpresa_(ctx, e.empresaId);
    return e.nombre + ': ' + (r.cambios.join('; ') || 'sin cambios') + (r.problemas.length ? '. PROBLEMAS: ' + r.problemas.join('; ') : '');
  });
  const resumen = [central].concat(empresas).join('\n');
  console.log(resumen);
  return resumen;
}

function instalarCentral_(email) {
  return conBloqueo_(() => {
    const p = props_();
    let ss;
    if (p.getProperty('CENTRAL_ID')) {
      ss = SpreadsheetApp.openById(p.getProperty('CENTRAL_ID'));
    } else {
      ss = SpreadsheetApp.create('RUNO · Registro central');
      p.setProperty('CENTRAL_ID', ss.getId());
    }
    if (!p.getProperty('CLAVE_FIRMA')) p.setProperty('CLAVE_FIRMA', secreto_());
    if (!p.getProperty('PLATAFORMA_EMAIL')) p.setProperty('PLATAFORMA_EMAIL', email);
    const cambios = asegurarEsquema_(ss, TABLAS_CENTRAL);
    SpreadsheetApp.flush();
    const db = dbCentral_();
    const ahora = new Date().toISOString();
    const existente = db.filas('Usuarios').find((u) => u.email === email);
    const version = db.porId('Esquema', 'version');
    if (!existente || !version || version.valor !== VERSION_ESQUEMA) {
      const usuario = existente || { usuarioId: nuevoId_('usr'), email, estado: 'ACTIVO', creadoEn: ahora, modificadoEn: ahora };
      const tx = new Tx(db, { opId: Utilities.getUuid(), accion: 'instalar', usuario, huella: '', ahora });
      if (!existente) tx.insertar('Usuarios', usuario);
      if (!version) tx.insertar('Esquema', { clave: 'version', valor: VERSION_ESQUEMA, modificadoEn: ahora });
      else if (version.valor !== VERSION_ESQUEMA) tx.actualizar('Esquema', 'version', { valor: VERSION_ESQUEMA, modificadoEn: ahora });
      tx.auditar('INSTALACION', 'Plataforma', 'central', null, cambios);
      tx.confirmar({});
    }
    CacheService.getScriptCache().remove('directorio');
    return 'RUNO ' + VERSION_APP + '. Registro central, cambios: ' + (cambios.join('; ') || 'ninguno') + '. Problemas: ' +
      (verificarEsquema_(ss, TABLAS_CENTRAL).join('; ') || 'ninguno');
  });
}

/** Muestra en el registro qué falta configurar, sin revelar secretos. */
function estadoInstalacion() {
  exigirDueno_();
  const p = props_().getProperties();
  const estado = ['CENTRAL_ID', 'CLAVE_FIRMA', 'PLATAFORMA_EMAIL', 'WEBAPP_URL', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'RECURSOS_URL']
    .map((k) => k + ': ' + (p[k] ? 'configurado' : 'FALTA')).join('\n');
  console.log(estado);
  return estado;
}
