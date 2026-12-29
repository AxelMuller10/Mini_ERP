/**
 * Modelo de datos. Cada tabla es una hoja; la primera columna es siempre el identificador.
 * Para evolucionar: agregar columnas AL FINAL (o tablas) y subir VERSION_ESQUEMA.
 * asegurarEsquema_ aplica los agregados sin tocar los datos existentes.
 */
const VERSION_APP = '2.0.0';
const VERSION_ESQUEMA = 3;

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
    'stockMinimo', 'stockSeguridad', 'puntoReposicion', 'stockObjetivo', 'codigoBarras', 'ubicacion', 'estado',
    'version', 'creadoEn', 'modificadoEn', 'kgPorUnidad', 'controlaVencimiento', 'revisar'],
  CodigosBarras: ['codigoId', 'codigo', 'productoId', 'presentacionId', 'cantidad', 'origen', 'estado', 'creadoEn', 'modificadoEn'],
  Presentaciones: ['presentacionId', 'productoId', 'nombre', 'factor', 'precio', 'estado', 'creadoEn', 'modificadoEn'],
  Stock: ['productoId', 'cantidad', 'modificadoEn'],
  MovStock: ['movStockId', 'fecha', 'fechaHora', 'productoId', 'tipo', 'cantidad', 'unidad', 'factor', 'cantidadBase',
    'stockPosterior', 'costoUnitario', 'refTipo', 'refId', 'motivo', 'usuarioId', 'opId'],
  Lotes: ['loteId', 'productoId', 'codigo', 'vencimiento', 'cantidadInicial', 'saldo', 'ingresoId', 'creadoEn', 'modificadoEn'],
  MovLotes: ['movLoteId', 'loteId', 'productoId', 'cantidad', 'refTipo', 'refId', 'fechaHora', 'opId'],
  Proveedores: ['proveedorId', 'nombre', 'cuit', 'telefono', 'email', 'direccion', 'observaciones', 'estado', 'version', 'creadoEn',
    'modificadoEn'],
  MovProveedores: ['movProveedorId', 'fecha', 'fechaHora', 'proveedorId', 'tipo', 'importe', 'refTipo', 'refId', 'detalle', 'usuarioId', 'opId'],
  Ingresos: ['ingresoId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'proveedorId', 'proveedorNombre', 'comprobante',
    'subtotal', 'descuento', 'adicionales', 'adicionalesDetalle', 'distribucion', 'total', 'pagado', 'pendiente', 'recepcion', 'observaciones',
    'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  IngresosDetalle: ['detalleId', 'ingresoId', 'linea', 'productoId', 'productoNombre', 'presentacionId', 'presentacionNombre', 'factor',
    'cantidad', 'cantidadBase', 'recibidaBase', 'canceladaBase', 'costoUnitario', 'importe', 'descuento', 'adicional', 'costoFinalBase'],
  Recepciones: ['recepcionId', 'ingresoId', 'detalleId', 'productoId', 'cantidadBase', 'loteId', 'fecha', 'fechaHora', 'usuarioId', 'opId'],
  Clientes: ['clienteId', 'nombre', 'telefono', 'email', 'direccion', 'observaciones', 'limiteCredito', 'estado',
    'version', 'creadoEn', 'modificadoEn'],
  SaldosClientes: ['clienteId', 'saldo', 'modificadoEn'],
  MovCuentaCorriente: ['movCcId', 'fecha', 'fechaHora', 'clienteId', 'tipo', 'importe', 'saldoPosterior', 'refTipo',
    'refId', 'usuarioId', 'opId'],
  Ventas: ['ventaId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'canalId', 'entrega',
    'direccionEntrega', 'clienteId', 'clienteNombre', 'bruto', 'descuentoLineas', 'descuentoGlobalPorc',
    'descuentoGlobal', 'total', 'cobrado', 'pendiente', 'descuentoAutorizadoPor', 'observaciones', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'comprobanteExternoId', 'sistemaExterno', 'sincEstado', 'sincFecha',
    'sincError', 'opId'],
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
    'usuarioId', 'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Retiros: ['retiroId', 'fecha', 'fechaHora', 'socioId', 'importe', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Aportes: ['aporteId', 'grupoId', 'fecha', 'fechaHora', 'socioId', 'importe', 'porcentaje', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId']
}, TABLAS_COMUNES);

/** Parámetros iniciales editables. No contiene datos comerciales reales. */
function configInicial_(nombreEmpresa) {
  const lista = (pares) => pares.map(([id, nombre]) => ({ id, nombre, activo: true }));
  return {
    empresa: { nombreComercial: nombreEmpresa, telefono: '', email: '', direccion: '' },
    marca: { colorPrimario: '#141b2d', colorSecundario: '#14968a', logo: '' },
    regional: { moneda: 'ARS', zonaHoraria: 'America/Argentina/Buenos_Aires' },
    ventas: { descuentoMaxPorc: 0, globalSobrePromociones: false },
    inventario: { umbralGeneral: null, diasVencimiento: 30 },
    compras: { actualizarCosto: 'ULTIMO', distribucion: 'VALOR' },
    canales: lista([['mostrador', 'Mostrador'], ['whatsapp', 'WhatsApp']]),
    mediosPago: lista([['efectivo', 'Efectivo'], ['transferencia', 'Transferencia bancaria'], ['debito', 'Tarjeta de débito'],
      ['credito', 'Tarjeta de crédito'], ['mercadopago', 'Mercado Pago']]),
    categoriasGasto: lista([['sueldos', 'Sueldos'], ['combustible', 'Combustible'], ['vehiculos', 'Cuotas de vehículos'],
      ['servicios', 'Servicios'], ['alquileres', 'Alquileres del negocio'], ['mantenimiento', 'Mantenimiento'],
      ['impuestos', 'Impuestos'], ['otros', 'Otros gastos operativos']]),
    unidades: lista([['unidad', 'Unidad'], ['kg', 'Kilogramo'], ['litro', 'Litro']]),
    socios: lista([['socio1', 'Socio 1'], ['socio2', 'Socio 2']])
  };
}

/**
 * Crea hojas y columnas faltantes. Idempotente: no borra ni reordena nada.
 * Devuelve la lista de cambios aplicados (vacía si ya estaba todo).
 */
function asegurarEsquema_(ss, tablas) {
  const cambios = [];
  Object.keys(tablas).forEach((nombre) => {
    const columnas = tablas[nombre];
    let hoja = ss.getSheetByName(nombre);
    const nueva = !hoja;
    if (nueva) {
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
      if (!nueva) cambios.push(nombre + ': ' + faltan.join(', '));
    }
  });
  const sobrante = ss.getSheets().filter((h) => !tablas[h.getName()] && h.getLastRow() === 0);
  sobrante.forEach((h) => ss.deleteSheet(h));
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
