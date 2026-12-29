/**
 * Ventas. Reglas de precio:
 *  1. El precio base sale siempre del maestro en el servidor (presentación con precio propio, o precio base × equivalencia).
 *  2. Cada línea lleva UN solo beneficio. Si el vendedor carga un descuento manual, ese reemplaza al automático. Si no, se aplica
 *     el más conveniente para el cliente entre su precio especial y las promociones vigentes. Nunca se suman.
 *  3. Un combo es una línea propia: sus componentes no reciben otros beneficios.
 *  4. El descuento global porcentual se aplica al final. Por defecto alcanza solo a las líneas sin beneficio automático ni combo.
 *  5. El máximo sin permiso especial se controla sobre lo que decide el vendedor: descuento manual más parte del global.
 */
function accionesVentas_() {
  return {
    'ventas.confirmar': { ambito: 'empresa', permiso: 'ventas.crear', escribe: true, fn: confirmarVenta_ },
    'ventas.listar': { ambito: 'empresa', permiso: 'ventas.ver', fn: listarVentas_ },
    'ventas.detalle': { ambito: 'empresa', permiso: 'ventas.ver', fn: detalleVenta_ },
    'ventas.anular': { ambito: 'empresa', permiso: 'ventas.anular', escribe: true, fn: anularVenta_ }
  };
}

/** Avisos que no bloquean: el usuario debe aceptarlos y reenviar la misma operación. */
function pedirConfirmacion_(datos, avisos) {
  const aceptados = Array.isArray(datos.avisosAceptados) ? datos.avisosAceptados : [];
  const faltan = avisos.filter((a) => aceptados.indexOf(a.tipo) < 0);
  if (faltan.length) throw new ErrorApp('REQUIERE_CONFIRMACION', faltan.map((a) => a.mensaje).join('\n'), faltan);
}

/**
 * Cálculo puro, en centavos, compartido con el navegador (ver doGet): no debe usar nada de Apps Script ni del contexto.
 * v.lineas: { precio, cantidad, manual: {tipo, valor}|null, especial: precio|null, promos: [], combo: índice|null }
 * v.combos: [precio total del combo por la cantidad vendida]
 */
function calcularVenta_(v) {
  const importe = (precio, cantidad) => Math.round(redondear_(cent_(precio) * cantidad, 4));
  const lineas = v.lineas.map((l) => {
    const r = { bruto: importe(l.precio, l.cantidad), dto: 0, tipo: null, valor: null, promocionId: null, nombre: null, global: 0 };
    if (l.combo !== null) return Object.assign(r, { tipo: 'COMBO' });
    if (l.manual) {
      r.tipo = l.manual.tipo;
      r.valor = l.manual.valor;
      r.dto = r.tipo === 'PORCENTAJE' ? Math.round((r.bruto * r.valor) / 100) : cent_(r.valor);
      return r;
    }
    const opciones = l.promos.map((p) => {
      let d = 0;
      if (p.tipo === 'CANTIDAD' && l.cantidad >= p.cantidadMinima) d = Math.round((r.bruto * p.porcentaje) / 100);
      if (p.tipo === 'SEGUNDA_UNIDAD') d = Math.round((importe(l.precio, Math.floor(l.cantidad / 2)) * p.porcentaje) / 100);
      return { tipo: 'PROMOCION', dto: d, valor: p.porcentaje, promocionId: p.promocionId, nombre: p.nombre };
    });
    if (l.especial !== null) opciones.unshift({ tipo: 'PRECIO_CLIENTE', dto: r.bruto - importe(l.especial, l.cantidad), valor: l.especial, promocionId: null, nombre: 'Precio especial' });
    const mejor = opciones.reduce((a, b) => (b.dto > a.dto ? b : a), { dto: 0 });
    return Object.assign(r, mejor);
  });
  v.combos.forEach((total, c) => {
    const suyas = lineas.filter((_, i) => v.lineas[i].combo === c);
    const suma = suyas.reduce((a, l) => a + l.bruto, 0);
    // Si los productos bajaron y sueltos cuestan menos que el combo, se cobra lo menor.
    repartir_(Math.max(0, suma - cent_(total)), suyas.map((l) => l.bruto)).forEach((d, i) => { suyas[i].dto = d; });
  });
  const automatico = (l) => ['COMBO', 'PROMOCION', 'PRECIO_CLIENTE'].indexOf(l.tipo) >= 0;
  const alcance = lineas.map((l) => (automatico(l) && !v.globalSobrePromociones ? 0 : l.bruto - l.dto));
  const global = Math.round((alcance.reduce((a, b) => a + b, 0) * v.globalPorc) / 100);
  repartir_(global, alcance).forEach((g, i) => { lineas[i].global = g; });
  lineas.forEach((l) => { l.neto = l.bruto - l.dto - l.global; l.manual = (automatico(l) ? 0 : l.dto) + l.global; });
  const suma = (k) => lineas.reduce((a, l) => a + l[k], 0);
  return { lineas, bruto: suma('bruto'), dto: suma('dto'), global: suma('global'), total: suma('neto') };
}

/** Convierte lo pedido en líneas con datos del maestro; expande los combos en sus componentes. */
function prepararLineas_(ctx, items, clienteId) {
  const lineas = [];
  const combos = [];
  const promos = ctx.db.filas('Promociones').filter((p) => promocionVigente_(ctx, p));
  const especiales = clienteId ? ctx.db.filas('PreciosCliente').filter((x) => x.clienteId === clienteId && x.estado === 'ACTIVO') : [];
  const agregar = (it, combo) => {
    const p = ctx.db.porId('Productos', it.productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId, it.pesoUnidad);
    if (pres.precio === null) fallo_(p.nombre + ' no tiene precio cargado.');
    // Por unidad alternativa se calcula en unidad base: mismo precio por kg, mismas promociones y mismo precio especial.
    const alt = pres.presentacionId === ALTERNATIVA;
    const cantidadBase = redondear_(it.cantidad * pres.factor, 3);
    if (!cantidadBase) fallo_('La cantidad de ' + p.nombre + ' es demasiado chica.');
    const mismo = (x) => x.productoId === p.productoId && x.presentacionId === (alt ? null : pres.presentacionId);
    const especial = especiales.find(mismo);
    lineas.push({
      producto: p, pres, precio: alt ? p.precio : pres.precio, cantidad: alt ? cantidadBase : it.cantidad, cantidadVista: it.cantidad, cantidadBase, combo, manual: it.manual || null,
      especial: especial ? especial.precio : null, promos: promos.filter((x) => x.tipo !== 'COMBO' && mismo(x))
    });
  };
  lista_(items, 'Productos', 100).forEach((it) => {
    objeto_(it, 'Línea');
    if (it.comboId) {
      const c = promos.find((x) => x.promocionId === it.comboId && x.tipo === 'COMBO');
      if (!c) fallo_('Un combo ya no está vigente.');
      const veces = numero_(it.cantidad, 'Cantidad de ' + c.nombre, { obligatorio: true, mayorQue: 0, decimales: 0, max: 1e5 });
      combos.push({ promocion: c, total: redondear_(c.precioCombo * veces, 2) });
      JSON.parse(c.componentes).forEach((x) => agregar(Object.assign({}, x, { cantidad: redondear_(x.cantidad * veces, 3) }), combos.length - 1));
      return;
    }
    const nombre = (ctx.db.porId('Productos', it.productoId) || {}).nombre || 'producto';
    const cantidad = numero_(it.cantidad, 'Cantidad de ' + nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 });
    let manual = null;
    if (it.descuentoTipo) {
      const tipo = uno_(it.descuentoTipo, ['PORCENTAJE', 'IMPORTE'], 'Tipo de descuento');
      const valor = numero_(it.descuentoValor, 'Descuento de ' + nombre, { obligatorio: true, min: 0, max: tipo === 'PORCENTAJE' ? 100 : undefined });
      if (valor) manual = { tipo, valor };
    }
    agregar({ productoId: it.productoId, presentacionId: it.presentacionId, pesoUnidad: it.pesoUnidad, cantidad, manual }, null);
  });
  if (!lineas.length) fallo_('Agregá al menos un producto.');
  return { lineas, combos };
}

function calcularLineas_(ctx, items, globalPorc, clienteId) {
  const { lineas, combos } = prepararLineas_(ctx, items, clienteId);
  const r = calcularVenta_({ lineas, combos: combos.map((c) => c.total), globalPorc, globalSobrePromociones: ctx.config.ventas.globalSobrePromociones === true });
  return lineas.map((l, i) => {
    const c = r.lineas[i];
    if (!c.bruto) fallo_('El importe de ' + l.producto.nombre + ' es cero.');
    if (c.dto > c.bruto) fallo_('El descuento de ' + l.producto.nombre + ' supera su importe.');
    if (l.combo !== null) { c.promocionId = combos[l.combo].promocion.promocionId; c.nombre = combos[l.combo].promocion.nombre; }
    return Object.assign({ producto: l.producto, pres: l.pres, cantidad: l.cantidadVista, cantidadBase: l.cantidadBase }, c);
  });
}

function confirmarVenta_(ctx, datos) {
  const canal = elegir_(ctx, 'canales', datos.canalId, 'Canal de venta');
  const entrega = uno_(datos.entrega, ['RETIRO', 'REPARTO'], 'Modalidad de entrega');
  const cliente = datos.clienteId ? ctx.db.porId('Clientes', datos.clienteId) : null;
  if (datos.clienteId && (!cliente || cliente.estado !== 'ACTIVO')) fallo_('El cliente no existe o está inactivo.');
  const direccion = texto_(datos.direccionEntrega, 'Dirección de entrega') || (entrega === 'REPARTO' && cliente ? cliente.direccion : null);
  if (entrega === 'REPARTO' && !direccion) fallo_('Indicá la dirección de entrega.');

  const globalPorc = numero_(datos.descuentoGlobalPorc, 'Descuento global', { min: 0, max: 100 }) || 0;
  const lineas = calcularLineas_(ctx, datos.items, globalPorc, cliente && cliente.clienteId);
  const suma = (k) => lineas.reduce((a, l) => a + l[k], 0);
  const total = suma('neto');

  // Se compara en centavos con un centavo de tolerancia por línea, por el redondeo del reparto.
  const max = ctx.config.ventas.descuentoMaxPorc;
  const excede = lineas.some((l) => l.manual > Math.ceil((l.bruto * max) / 100) + (max ? 1 : 0));
  if (excede && !ctx.puede('ventas.descuentoExtra')) {
    throw new ErrorApp('DESCUENTO_NO_AUTORIZADO', 'El descuento supera el máximo permitido (' + max + ' %).');
  }
  if (datos.totalEsperado !== pesos_(total)) {
    throw new ErrorApp('PRECIO_CAMBIADO', 'El total cambió a ' + moneda_(pesos_(total)) + ' porque se actualizaron precios o promociones. Revisá la venta.', { total: pesos_(total) });
  }

  const pagos = validarPagos_(ctx, datos.pagos || []);
  const cobrado = pagos.reduce((a, p) => a + cent_(p.importe), 0);
  if (cobrado > total) fallo_('Los pagos superan el total de la venta.');
  const pendiente = total - cobrado;
  if (pendiente && !cliente) fallo_('Para dejar saldo pendiente seleccioná un cliente registrado.');

  // Avisos no bloqueantes, calculados con datos leídos dentro del bloqueo.
  const avisos = [];
  const salida = {};
  lineas.forEach((l) => { salida[l.producto.productoId] = redondear_((salida[l.producto.productoId] || 0) + l.cantidadBase, 3); });
  const cortos = Object.keys(salida).filter((id) => salida[id] > (ctx.db.porId('Stock', id) || { cantidad: 0 }).cantidad);
  if (cortos.length) {
    avisos.push({
      tipo: 'STOCK_INSUFICIENTE', mensaje: 'Stock insuficiente: ' + cortos.map((id) => ctx.db.porId('Productos', id).nombre + ' (hay ' +
        (ctx.db.porId('Stock', id) || { cantidad: 0 }).cantidad + ', se venden ' + salida[id] + ')').join('; ') + '. El stock quedará negativo.'
    });
  }
  if (pendiente && cliente.limiteCredito !== null) {
    const futuro = cent_(saldoCliente_(ctx, cliente.clienteId)) + pendiente;
    if (futuro > cent_(cliente.limiteCredito)) {
      avisos.push({ tipo: 'LIMITE_CREDITO', mensaje: cliente.nombre + ' superará su límite de crédito: deberá ' + moneda_(pesos_(futuro)) + ' (límite ' + moneda_(cliente.limiteCredito) + ').' });
    }
  }
  pedirConfirmacion_(datos, avisos);

  const ventaId = nuevoId_('ven');
  const numero = siguienteNumero_(ctx, 'venta');
  const nombre = ctx.membresia.nombre;
  const hayDescuento = suma('dto') + suma('global') > 0;
  const hayManual = suma('manual') > 0;
  ctx.tx.insertar('Ventas', {
    ventaId, numero, fecha: ctx.hoy, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: nombre, canalId: canal.id,
    entrega, direccionEntrega: entrega === 'REPARTO' ? direccion : null, clienteId: cliente ? cliente.clienteId : null,
    clienteNombre: cliente ? cliente.nombre : texto_(datos.clienteNombre, 'Nombre del cliente', { max: 120 }) || 'Consumidor ocasional',
    bruto: pesos_(suma('bruto')), descuentoLineas: pesos_(suma('dto')), descuentoGlobalPorc: globalPorc, descuentoGlobal: pesos_(suma('global')),
    total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente), descuentoAutorizadoPor: hayManual ? ctx.usuario.usuarioId : null,
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: 'CONFIRMADA', opId: ctx.tx.meta.opId,
    origen: 'RUNO', estado_fiscal: 'NO_FISCAL', reintentos_fiscales: 0
  });
  lineas.forEach((l, i) => {
    ctx.tx.insertar('VentasDetalle', {
      detalleId: nuevoId_('vde'), ventaId, linea: i + 1, productoId: l.producto.productoId, sku: l.producto.sku, productoNombre: l.producto.nombre,
      presentacionId: l.pres.presentacionId, presentacionNombre: l.pres.nombre, factor: l.pres.factor, cantidad: l.cantidad,
      cantidadBase: l.cantidadBase, precioBase: l.pres.precio, descuentoTipo: l.tipo, descuentoValor: l.valor, descuentoLinea: pesos_(l.dto),
      descuentoGlobal: pesos_(l.global), neto: pesos_(l.neto), precioFinal: redondear_(pesos_(l.neto) / l.cantidad, 4), costoUnitario: l.producto.costo,
      promocionId: l.promocionId, descuentoNombre: l.nombre
    });
    moverStock_(ctx, {
      producto: l.producto, tipo: 'VENTA', cantidad: -l.cantidad, unidad: l.pres.nombre, factor: l.pres.factor, cantidadBase: -l.cantidadBase,
      refTipo: 'VENTA', refId: ventaId
    });
  });
  registrarPagos_(ctx, pagos, 'VENTA', ventaId, 'COBRO_VENTA', 'Venta ' + numero);
  if (pendiente) moverCuenta_(ctx, cliente.clienteId, 'CARGO', pesos_(pendiente), 'VENTA', ventaId);
  ctx.tx.auditar('VENTA_CONFIRMADA', 'Venta', ventaId, null, {
    numero, total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente), avisosAceptados: avisos.map((a) => a.tipo)
  });
  if (hayDescuento) {
    ctx.tx.auditar('DESCUENTO_APLICADO', 'Venta', ventaId, { bruto: pesos_(suma('bruto')) }, {
      lineas: pesos_(suma('dto')), manual: pesos_(suma('manual')), beneficios: lineas.map((l) => l.nombre).filter((n, i, t) => n && t.indexOf(n) === i), global: pesos_(suma('global')), porcentajeGlobal: globalPorc, fueraDeLimite: excede
    });
  }
  return { ventaId, numero, total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente) };
}

function siguienteNumero_(ctx, contador) {
  const c = ctx.db.porId('Contadores', contador);
  if (c) return ctx.tx.actualizar('Contadores', contador, { valor: c.valor + 1 }).valor;
  ctx.tx.insertar('Contadores', { contadorId: contador, valor: 1 });
  return 1;
}

function listarVentas_(ctx, datos) {
  const q = normalizar_(datos.q);
  const filas = filtrarFechas_(ctx.db.filas('Ventas'), datos).filter((v) => (!datos.estado || v.estado === datos.estado) &&
    (!datos.origen || v.origen === datos.origen) && (!q || normalizar_([v.numero, v.clienteNombre, v.comprobante_externo].join(' ')).indexOf(q) >= 0)).reverse();
  const r = paginar_(filas, datos);
  const vigentes = filas.filter((v) => v.estado === 'CONFIRMADA');
  r.totales = {
    ventas: vigentes.length, total: pesos_(vigentes.reduce((a, v) => a + cent_(v.total), 0)),
    pendiente: pesos_(vigentes.reduce((a, v) => a + cent_(v.pendiente), 0))
  };
  return r;
}

function detalleVenta_(ctx, datos) {
  const v = ctx.db.porId('Ventas', datos.ventaId);
  if (!v) throw new ErrorApp('NO_ENCONTRADO', 'La venta no existe.');
  const medios = nombresLista_(ctx, 'mediosPago');
  const verCostos = ctx.puede('costos.ver');
  return {
    venta: Object.assign({}, v, { canal: nombresLista_(ctx, 'canales')[v.canalId], anuladaPorNombre: mapaUsuarios_(ctx)[v.anuladaPor] || null }),
    lineas: ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).map((d) => {
      const r = Object.assign({}, d);
      if (!verCostos) delete r.costoUnitario;
      return r;
    }),
    pagos: ctx.db.filas('Pagos').filter((p) => p.refId === v.ventaId).map((p) => ({ medio: medios[p.medioId], importe: p.importe }))
  };
}

/** Cambia el estado una sola vez y guarda responsable y motivo. */
function marcarAnulado_(ctx, tabla, datos, accion, entidad) {
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const fila = ctx.db.porId(tabla, datos.id);
  if (!fila) throw new ErrorApp('NO_ENCONTRADO', 'El registro no existe.');
  if (fila.estado !== (tabla === 'Ventas' ? 'CONFIRMADA' : 'CONFIRMADO')) throw new ErrorApp('YA_ANULADO', 'El registro ya estaba anulado.');
  const antes = { estado: fila.estado };
  const estado = tabla === 'Ventas' ? 'ANULADA' : 'ANULADO';
  ctx.tx.actualizar(tabla, datos.id, { estado, anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo });
  ctx.tx.auditar(accion, entidad, datos.id, antes, { estado }, motivo);
  return { fila, motivo };
}

function anularVenta_(ctx, datos) {
  const { fila: v, motivo } = marcarAnulado_(ctx, 'Ventas', datos, 'VENTA_ANULADA', 'Venta');
  revertirVenta_(ctx, v, motivo);
  return { ventaId: v.ventaId };
}

/** Compensa stock, lotes, dinero y cuenta corriente. Una venta importada como solo registro no movió nada, así que no hay qué compensar. */
function revertirVenta_(ctx, v, motivo) {
  if (v.solo_registro) return;
  ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).forEach((d) => {
    moverStock_(ctx, {
      producto: ctx.db.porId('Productos', d.productoId), tipo: 'ANULACION_VENTA', cantidad: d.cantidad, unidad: d.presentacionNombre,
      factor: d.factor, cantidadBase: d.cantidadBase, refTipo: 'VENTA', refId: v.ventaId, motivo, costoUnitario: d.costoUnitario
    });
  });
  revertirLotes_(ctx, 'VENTA', v.ventaId);
  revertirDinero_(ctx, 'VENTA', v.ventaId);
  if (v.pendiente) moverCuenta_(ctx, v.clienteId, 'ANULACION_CARGO', -v.pendiente, 'VENTA', v.ventaId);
}
