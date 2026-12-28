/**
 * Funciones para ejecutar desde el editor de Apps Script. Son globales sin "_" para que el editor las muestre,
 * por eso cada una verifica que quien la ejecuta sea el dueño del script.
 */
function exigirDueno_() {
  const activo = Session.getActiveUser().getEmail();
  if (!activo || activo !== Session.getEffectiveUser().getEmail()) throw new Error('Solo el dueño del script puede ejecutar esta función.');
  return activo.toLowerCase();
}

/** Paso 1. Crea la planilla central y registra al dueño. Se puede repetir sin duplicar nada. */
function instalar() {
  const email = exigirDueno_();
  return conBloqueo_(() => {
    const p = props_();
    let ss;
    if (p.getProperty('CENTRAL_ID')) {
      ss = SpreadsheetApp.openById(p.getProperty('CENTRAL_ID'));
    } else {
      ss = SpreadsheetApp.create('ERP · Registro central');
      p.setProperty('CENTRAL_ID', ss.getId());
    }
    if (!p.getProperty('CLAVE_FIRMA')) p.setProperty('CLAVE_FIRMA', secreto_());
    if (!p.getProperty('PLATAFORMA_EMAIL')) p.setProperty('PLATAFORMA_EMAIL', email);
    const cambios = asegurarEsquema_(ss, TABLAS_CENTRAL);
    SpreadsheetApp.flush();
    const db = dbCentral_();
    const ahora = new Date().toISOString();
    const existente = db.filas('Usuarios').find((u) => u.email === email);
    if (!existente || !db.porId('Esquema', 'version')) {
      const usuario = existente || { usuarioId: nuevoId_('usr'), email, estado: 'ACTIVO', creadoEn: ahora, modificadoEn: ahora };
      const tx = new Tx(db, { opId: Utilities.getUuid(), accion: 'instalar', usuario, huella: '', ahora });
      if (!existente) tx.insertar('Usuarios', usuario);
      if (!db.porId('Esquema', 'version')) tx.insertar('Esquema', { clave: 'version', valor: VERSION_ESQUEMA, modificadoEn: ahora });
      tx.auditar('INSTALACION', 'Plataforma', 'central', null, cambios);
      tx.confirmar({});
    }
    CacheService.getScriptCache().remove('directorio');
    const resumen = 'Instalación correcta. Cambios: ' + (cambios.join('; ') || 'ninguno') + '. Problemas: ' +
      (verificarEsquema_(ss, TABLAS_CENTRAL).join('; ') || 'ninguno');
    console.log(resumen);
    return resumen;
  });
}

/** Muestra en el registro qué falta configurar, sin revelar secretos. */
function estadoInstalacion() {
  exigirDueno_();
  const p = props_().getProperties();
  const estado = ['CENTRAL_ID', 'CLAVE_FIRMA', 'PLATAFORMA_EMAIL', 'WEBAPP_URL', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET']
    .map((k) => k + ': ' + (p[k] ? 'configurado' : 'FALTA')).join('\n');
  console.log(estado);
  return estado;
}
