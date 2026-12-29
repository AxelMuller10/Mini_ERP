/**
 * Preparación para facturación electrónica. HOY NO FACTURA: no tiene direcciones de red, credenciales ni certificados, y ningún
 * comprobante de RUNO es válido como factura. Ver docs/MIGRACION_ARCA.md.
 *
 * FiscalAdapter es el único punto que se reemplaza al contratar un proveedor. El resto del sistema solo conoce estos tres métodos
 * y las columnas fiscales de Ventas. Es un objeto y no funciones sueltas para que Apps Script no lo exponga al navegador.
 */
const ESTADOS_FISCALES = ['NO_FISCAL', 'PENDIENTE_ARCA', 'FACTURADO', 'RECHAZADO', 'OBSERVADO'];

const FiscalAdapter = {
  /**
   * Arma los datos neutros de una venta, sin formato de ningún proveedor, y lista lo que falta para poder facturarla.
   * No escribe ni envía nada. Rechaza las ventas de otros sistemas: ya se facturaron, o no, en su origen.
   */
  prepararComprobante(ctx, ventaId) {
    const v = ctx.db.porId('Ventas', ventaId);
    if (!v) throw new ErrorApp('NO_ENCONTRADO', 'La venta no existe.');
    if (v.origen !== 'RUNO') throw new ErrorApp('NO_FACTURABLE', 'La venta viene de otro sistema: facturarla desde RUNO la duplicaría.');
    if (v.estado !== 'CONFIRMADA') throw new ErrorApp('NO_FACTURABLE', 'La venta está anulada.');
    if (v.estado_fiscal === 'FACTURADO') throw new ErrorApp('NO_FACTURABLE', 'La venta ya está facturada.');
    const f = ctx.db.porId('Config_Fiscal_Futura', ctx.empresaId) || {};
    const faltantes = ['cuit_empresa', 'punto_venta_previsto', 'condicion_iva_prevista'].filter((k) => !f[k])
      // Datos que RUNO todavía no pide: se agregan al activar (ver la guía).
      .concat(['tipo_comprobante', 'condicion_iva_receptor', 'documento_receptor', 'alicuota_iva_por_producto']);
    return {
      ventaId: v.ventaId, idempotencia: 'RUNO-' + v.ventaId, fecha: v.fecha, moneda: ctx.config.regional.moneda, total: v.total,
      emisor: { cuit: f.cuit_empresa || null, puntoVenta: f.punto_venta_previsto || null, condicionIva: f.condicion_iva_prevista || null },
      receptor: { nombre: v.clienteNombre, documento: null, condicionIva: null },
      lineas: ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).map((d) => ({ descripcion: d.productoNombre, cantidad: d.cantidad, unidad: d.presentacionNombre, importe: d.neto, alicuotaIva: null })),
      listo: false, faltantes
    };
  },

  /** Punto de conexión con el intermediario. Sin proveedor configurado, siempre se niega y no cambia ningún estado. */
  enviarAProveedorFiscal() {
    throw new ErrorApp('FISCAL_NO_ACTIVO', 'La facturación electrónica no está activada. Los comprobantes de RUNO son internos y no válidos como factura.');
  },

  /** Estado guardado en RUNO. Con un proveedor activo, además lo consultaría afuera antes de responder. */
  consultarEstado(ctx, ventaId) {
    const v = ctx.db.porId('Ventas', ventaId);
    if (!v) throw new ErrorApp('NO_ENCONTRADO', 'La venta no existe.');
    return { estado: v.estado_fiscal, comprobante: v.cae_o_comprobante_fiscal, fecha: v.fecha_sync_fiscal, error: v.error_fiscal, reintentos: v.reintentos_fiscales };
  }
};

/* ---- Datos previstos: se guardan desde ahora, no activan nada ---- */

function accionesFiscal_() {
  const e = { ambito: 'empresa', permiso: 'config.administrar' };
  return { 'fiscal.leer': Object.assign({}, e, { fn: leerFiscal_ }), 'fiscal.guardar': Object.assign({ escribe: true }, e, { fn: guardarFiscal_ }) };
}

function leerFiscal_(ctx) { return ctx.db.porId('Config_Fiscal_Futura', ctx.empresaId) || { empresa_id: ctx.empresaId, modo_actual: 'SOLO_INTERNO' }; }

/** Dígito verificador de CUIT. */
function cuitValido_(c) {
  if (!/^\d{11}$/.test(c)) return false;
  const suma = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((a, p, i) => a + p * Number(c[i]), 0);
  return (11 - (suma % 11)) % 11 === Number(c[10]);
}

function guardarFiscal_(ctx, datos) {
  if (datos.modo_actual === 'API_ARCA_FUTURA') fallo_('La facturación por API todavía no está disponible.');
  const cuit = (texto_(datos.cuit_empresa, 'CUIT', { max: 20 }) || '').replace(/[\s.-]/g, '') || null;
  if (cuit && !cuitValido_(cuit)) fallo_('CUIT: el número no es válido.');
  const n = {
    modo_actual: uno_(datos.modo_actual, ['SOLO_INTERNO', 'IMPORTACION_CSV'], 'Modo actual'), cuit_empresa: cuit,
    punto_venta_previsto: numero_(datos.punto_venta_previsto, 'Punto de venta', { min: 1, max: 99998, decimales: 0 }),
    condicion_iva_prevista: datos.condicion_iva_prevista ? uno_(datos.condicion_iva_prevista, ['RESPONSABLE_INSCRIPTO', 'MONOTRIBUTO', 'EXENTO'], 'Condición frente al IVA') : null,
    notas_migracion: texto_(datos.notas_migracion, 'Notas', { max: 1000 })
  };
  const previo = ctx.db.porId('Config_Fiscal_Futura', ctx.empresaId);
  const dif = diferencias_(previo || {}, n) || fallo_('No hay cambios para guardar.');
  const fila = Object.assign({ actualizado_en: ctx.ahora }, n);
  if (previo) ctx.tx.actualizar('Config_Fiscal_Futura', ctx.empresaId, fila);
  else ctx.tx.insertar('Config_Fiscal_Futura', Object.assign({ empresa_id: ctx.empresaId }, fila));
  ctx.tx.auditar('CONFIG_FISCAL_MODIFICADA', 'Config', 'fiscal', dif.antes, dif.despues);
  return fila;
}
