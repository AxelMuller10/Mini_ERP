/**
 * Modelo de datos. Cada tabla es una hoja; la primera columna es siempre el identificador.
 * Para evolucionar: agregar columnas AL FINAL (o tablas) y subir VERSION_ESQUEMA.
 * asegurarEsquema_ aplica los agregados sin tocar los datos existentes. Una columna que se deja de usar se saca de acá, pero
 * sigue en las planillas que ya la tienen: el sistema nunca borra hojas, filas ni columnas.
 */
const VERSION_APP = '2.4.0';
const VERSION_ESQUEMA = 6;

const TABLAS_COMUNES = {
  Operaciones: ['opId', 'accion', 'usuarioId', 'huella', 'resultado', 'fechaHora'],
  Auditoria: ['auditoriaId', 'fechaHora', 'empresaId', 'usuarioId', 'usuarioEmail', 'accion', 'entidad', 'entidadId',
    'antes', 'despues', 'motivo', 'resultado', 'opId'],
  Esquema: ['clave', 'valor', 'modificadoEn']
};

const TABLAS_CENTRAL = Object.assign({
  Empresas: ['empresaId', 'slug', 'nombre', 'spreadsheetId', 'estado', 'creadoEn', 'modificadoEn'],
  Usuarios: ['usuarioId', 'email', 'googleSub', 'estado', 'creadoEn', 'modificadoEn'],
  Membresias: ['membresiaId', 'usuarioId', 'empresaId', 'nombre', 'rol', 'permisosExtra', 'permisosQuitados', 'estado',
    'creadoEn', 'modificadoEn'],
  Sesiones: ['sesionId', 'usuarioId', 'creadoEn', 'venceEn', 'revocadaEn'],
  Respaldos: ['respaldoId', 'empresaId', 'nombre', 'spreadsheetId', 'fechaHora', 'resultado', 'detalle', 'filas']
}, TABLAS_COMUNES);

const TABLAS_EMPRESA = Object.assign({
  Config: ['clave', 'valor', 'modificadoEn', 'modificadoPor'],
  Contadores: ['contadorId', 'valor'],
  Categorias: ['categoriaId', 'nombre', 'padreId', 'estado', 'creadoEn', 'modificadoEn'],
  Productos: ['productoId', 'sku', 'nombre', 'descripcion', 'marca', 'categoriaId', 'unidadBase', 'costo', 'precio',
    'stockMinimo', 'codigoBarras', 'ubicacion', 'estado',
    'version', 'creadoEn', 'modificadoEn', 'kgPorUnidad', 'controlaVencimiento', 'revisar', 'proveedorId'],
  CodigosBarras: ['codigoId', 'codigo', 'productoId', 'presentacionId', 'cantidad', 'origen', 'estado', 'creadoEn', 'modificadoEn'],
  Presentaciones: ['presentacionId', 'productoId', 'nombre', 'factor', 'precio', 'estado', 'creadoEn', 'modificadoEn'],
  Stock: ['productoId', 'cantidad', 'modificadoEn'],
  MovStock: ['movStockId', 'fecha', 'fechaHora', 'productoId', 'tipo', 'cantidad', 'unidad', 'factor', 'cantidadBase',
    'stockPosterior', 'costoUnitario', 'refTipo', 'refId', 'motivo', 'usuarioId', 'opId'],
  Lotes: ['loteId', 'productoId', 'codigo', 'vencimiento', 'cantidadInicial', 'saldo', 'ingresoId', 'creadoEn', 'modificadoEn'],
  MovLotes: ['movLoteId', 'loteId', 'productoId', 'cantidad', 'refTipo', 'refId', 'fechaHora', 'opId'],
  Proveedores: ['proveedorId', 'nombre', 'cuit', 'telefono', 'email', 'direccion', 'observaciones', 'estado', 'version', 'creadoEn',
    'modificadoEn', 'diasEntrega'],
  MovProveedores: ['movProveedorId', 'fecha', 'fechaHora', 'proveedorId', 'tipo', 'importe', 'refTipo', 'refId', 'detalle', 'usuarioId', 'opId'],
  Ingresos: ['ingresoId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'proveedorId', 'proveedorNombre', 'comprobante',
    'subtotal', 'descuento', 'adicionales', 'adicionalesDetalle', 'total', 'pagado', 'pendiente', 'recepcion', 'observaciones',
    'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  IngresosDetalle: ['detalleId', 'ingresoId', 'linea', 'productoId', 'productoNombre', 'presentacionId', 'presentacionNombre', 'factor',
    'cantidad', 'cantidadBase', 'recibidaBase', 'canceladaBase', 'costoUnitario', 'importe', 'descuento', 'costoFinalBase'],
  Pedidos: ['pedidoId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'proveedorId', 'proveedorNombre', 'canal', 'introduccion',
    'retiro', 'cierre', 'estado', 'error', 'destino', 'asunto', 'mensaje', 'confirmadoPor', 'confirmadoPorNombre', 'confirmadoEn', 'enviadoEn',
    'version', 'modificadoEn', 'opId'],
  PedidosDetalle: ['detalleId', 'pedidoId', 'linea', 'productoId', 'productoNombre', 'marca', 'presentacionId', 'presentacionNombre', 'factor',
    'cantidad', 'estado'],
  Recepciones: ['recepcionId', 'ingresoId', 'detalleId', 'productoId', 'cantidadBase', 'loteId', 'fecha', 'fechaHora', 'usuarioId', 'opId'],
  Clientes: ['clienteId', 'nombre', 'telefono', 'email', 'direccion', 'observaciones', 'limiteCredito', 'estado',
    'version', 'creadoEn', 'modificadoEn'],
  SaldosClientes: ['clienteId', 'saldo', 'modificadoEn'],
  MovCuentaCorriente: ['movCcId', 'fecha', 'fechaHora', 'clienteId', 'tipo', 'importe', 'saldoPosterior', 'refTipo',
    'refId', 'usuarioId', 'opId'],
  Ventas: ['ventaId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'canalId', 'entrega',
    'direccionEntrega', 'clienteId', 'clienteNombre', 'bruto', 'descuentoLineas', 'descuentoGlobalPorc',
    'descuentoGlobal', 'total', 'cobrado', 'pendiente', 'descuentoAutorizadoPor', 'observaciones', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId',
    'origen', 'comprobante_externo', 'sistema_origen', 'hash_importacion', 'lote_importacion_id', 'estado_fiscal',
    'cae_o_comprobante_fiscal', 'fecha_sync_fiscal', 'error_fiscal', 'reintentos_fiscales', 'solo_registro'],
  VentasDetalle: ['detalleId', 'ventaId', 'linea', 'productoId', 'sku', 'productoNombre', 'presentacionId',
    'presentacionNombre', 'factor', 'cantidad', 'cantidadBase', 'precioBase', 'descuentoTipo', 'descuentoValor',
    'descuentoLinea', 'descuentoGlobal', 'neto', 'precioFinal', 'costoUnitario',
    'promocionId', 'descuentoNombre'],
  Promociones: ['promocionId', 'nombre', 'tipo', 'productoId', 'presentacionId', 'cantidadMinima', 'porcentaje', 'componentes',
    'precioCombo', 'desde', 'hasta', 'estado', 'version', 'creadoEn', 'modificadoEn'],
  PreciosCliente: ['precioClienteId', 'clienteId', 'productoId', 'presentacionId', 'precio', 'estado', 'creadoEn', 'modificadoEn'],
  Cobros: ['cobroId', 'numero', 'fecha', 'fechaHora', 'clienteId', 'total', 'observaciones', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Pagos: ['pagoId', 'refTipo', 'refId', 'medioId', 'importe', 'fecha', 'fechaHora'],
  MovDinero: ['movDineroId', 'fecha', 'fechaHora', 'medioId', 'tipo', 'importe', 'refTipo', 'refId', 'detalle',
    'usuarioId', 'opId'],
  Arqueos: ['arqueoId', 'fecha', 'fechaHora', 'medioId', 'esperado', 'contado', 'diferencia', 'ajustado', 'observaciones',
    'usuarioId', 'opId'],
  Gastos: ['gastoId', 'fecha', 'fechaHora', 'categoriaId', 'concepto', 'importe', 'medioId', 'observaciones',
    'usuarioId', 'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId', 'refTipo', 'refId'],
  Retiros: ['retiroId', 'fecha', 'fechaHora', 'socioId', 'importe', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Aportes: ['aporteId', 'grupoId', 'fecha', 'fechaHora', 'socioId', 'importe', 'porcentaje', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  // Las tablas y columnas de importación y preparación fiscal llevan los nombres pedidos en su especificación.
  Importaciones_Ventas: ['lote_id', 'empresa_id', 'fecha_hora', 'usuario', 'nombre_archivo', 'hash_archivo', 'total_filas', 'importadas',
    'omitidas_duplicadas', 'con_error', 'estado', 'observaciones', 'sistema_origen', 'solo_registro', 'importe_total', 'detalle_filas',
    'anulada_en', 'anulada_por', 'anulacion_motivo'],
  Alias_Productos_Externos: ['alias_id', 'empresa_id', 'sistema_origen', 'codigo_o_nombre_externo', 'producto_id', 'factor_conversion',
    'unidad_objetivo', 'actualizado_en', 'unidad_externa'],
  Config_Fiscal_Futura: ['empresa_id', 'modo_actual', 'cuit_empresa', 'punto_venta_previsto', 'condicion_iva_prevista',
    'proveedor_api_fiscal', 'notas_migracion', 'actualizado_en']
}, TABLAS_COMUNES);

const CATEGORIA_FLETES = { id: 'fletes', nombre: 'Fletes y gastos de compra' };

/** Parámetros iniciales editables. No contiene datos comerciales reales. */
function configInicial_(nombreEmpresa) {
  const lista = (pares) => pares.map(([id, nombre]) => ({ id, nombre, activo: true }));
  return {
    empresa: { nombreComercial: nombreEmpresa, telefono: '', email: '', direccion: '' },
    marca: { colorPrimario: '#141b2d', colorSecundario: '#14968a', logo: '' },
    regional: { moneda: 'ARS', zonaHoraria: 'America/Argentina/Buenos_Aires' },
    ventas: { descuentoMaxPorc: 0, globalSobrePromociones: false },
    inventario: { umbralGeneral: null, diasVencimiento: 30 },
    reposicion: { diasEntrega: 5, diasCobertura: 15, confianza: 95 },
    compras: {
      actualizarCosto: 'ULTIMO', pedidoIntroduccion: 'Hola, {proveedor}. Les escribimos de {empresa} para hacerles este pedido:',
      pedidoCierre: 'Muchas gracias.\n{empresa}'
    },
    canales: lista([['mostrador', 'Mostrador'], ['whatsapp', 'WhatsApp']]),
    mediosPago: lista([['efectivo', 'Efectivo'], ['transferencia', 'Transferencia bancaria'], ['debito', 'Tarjeta de débito'],
      ['credito', 'Tarjeta de crédito'], ['mercadopago', 'Mercado Pago']]),
    categoriasGasto: lista([['sueldos', 'Sueldos'], ['combustible', 'Combustible'], ['vehiculos', 'Cuotas de vehículos'],
      ['servicios', 'Servicios'], ['alquileres', 'Alquileres del negocio'], ['mantenimiento', 'Mantenimiento'],
      ['impuestos', 'Impuestos'], [CATEGORIA_FLETES.id, CATEGORIA_FLETES.nombre], ['otros', 'Otros gastos operativos']]),
    unidades: lista([['unidad', 'Unidad'], ['kg', 'Kilogramo'], ['litro', 'Litro']]),
    socios: lista([['socio1', 'Socio 1'], ['socio2', 'Socio 2']]),
    importacion: { plantillas: [] }
  };
}

/**
 * Hojas y columnas que faltan, sin modificar nada. Sirve para respaldar antes de completar la estructura.
 */
function faltantesEsquema_(ss, tablas) {
  return Object.keys(tablas).filter((nombre) => {
    const hoja = ss.getSheetByName(nombre);
    const ancho = hoja ? hoja.getLastColumn() : 0;
    const actuales = ancho ? hoja.getRange(1, 1, 1, ancho).getValues()[0].map(String) : [];
    return tablas[nombre].some((c) => actuales.indexOf(c) < 0);
  });
}

/**
 * Crea hojas y columnas faltantes. Idempotente: no borra ni reordena nada.
 * Devuelve la lista de cambios aplicados (vacía si ya estaba todo).
 * nueva: la planilla se acaba de crear; solo en ese caso se quita la hoja vacía que Google agrega.
 */
function asegurarEsquema_(ss, tablas, nueva) {
  const cambios = [];
  Object.keys(tablas).forEach((nombre) => {
    const columnas = tablas[nombre];
    let hoja = ss.getSheetByName(nombre);
    const falta = !hoja;
    if (falta) {
      hoja = ss.insertSheet(nombre);
      cambios.push('hoja ' + nombre);
    }
    const ancho = hoja.getLastColumn();
    const actuales = ancho ? hoja.getRange(1, 1, 1, ancho).getValues()[0].map(String) : [];
    if (actuales.length && actuales[0] !== columnas[0]) {
      throw new ErrorApp('ESQUEMA_INVALIDO', 'La hoja ' + nombre + ' no tiene la columna clave esperada (' + columnas[0] + ').');
    }
    const faltan = columnas.filter((c) => actuales.indexOf(c) < 0);
    if (faltan.length) {
      const necesarias = actuales.length + faltan.length;
      if (hoja.getMaxColumns() < necesarias) hoja.insertColumnsAfter(hoja.getMaxColumns(), necesarias - hoja.getMaxColumns());
      hoja.getRange(1, actuales.length + 1, 1, faltan.length).setValues([faltan]).setFontWeight('bold');
      hoja.setFrozenRows(1);
      if (!falta) cambios.push(nombre + ': ' + faltan.join(', '));
    }
  });
  if (nueva) ss.getSheets().filter((h) => !tablas[h.getName()] && h.getLastRow() === 0).forEach((h) => ss.deleteSheet(h));
  return cambios;
}

/** Diagnóstico de consistencia de la estructura, sin modificar nada. */
function verificarEsquema_(ss, tablas) {
  const problemas = [];
  Object.keys(tablas).forEach((nombre) => {
    const hoja = ss.getSheetByName(nombre);
    if (!hoja) { problemas.push('Falta la hoja ' + nombre); return; }
    const valores = hoja.getDataRange().getValues();
    const cab = valores[0].map(String);
    tablas[nombre].forEach((c) => { if (cab.indexOf(c) < 0) problemas.push(nombre + ': falta la columna ' + c); });
    const vistos = {};
    valores.slice(1).forEach((f, i) => {
      const id = String(f[0]);
      if (!id) problemas.push(nombre + ': fila ' + (i + 2) + ' sin identificador');
      else if (vistos[id]) problemas.push(nombre + ': identificador duplicado ' + id);
      vistos[id] = true;
    });
  });
  return problemas;
}
