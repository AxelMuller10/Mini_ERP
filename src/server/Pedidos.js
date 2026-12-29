/**
 * Pedidos a proveedores por correo o WhatsApp. Reglas:
 *  1. Nada sale sin que un dueño confirme ese pedido puntual ('pedidos.confirmar' no se puede otorgar a un operador).
 *  2. Se confirma exactamente lo que se vio: destino y mensaje viajan en la confirmación y tienen que coincidir con los vigentes.
 *  3. Correo: sale de la cuenta de Google que publicó RUNO, con el nombre de la empresa y las respuestas dirigidas a ella.
 *     Antes de enviar queda anotado ENVIANDO: si se corta en el medio, no se reenvía solo y el dueño decide.
 *  4. WhatsApp: sin la API de Meta no hay envío automático. RUNO abre el chat con el texto cargado y la persona toca enviar;
 *     por eso el pedido pasa a ENVIADO recién cuando ella lo marca.
 *  5. Un pedido no mueve stock, dinero ni deuda: eso ocurre al registrar el ingreso de mercadería.
 */
function accionesPedidos_() {
  const e = { ambito: 'empresa', escribe: true };
  return {
    'pedidos.preparar': { ambito: 'empresa', permiso: 'pedidos.crear', fn: prepararPedido_ },
    'pedidos.sugerir': { ambito: 'empresa', permiso: 'pedidos.crear', fn: sugerirPedidos_ },
    'pedidos.listar': { ambito: 'empresa', permiso: 'pedidos.crear', fn: listarPedidos_ },
    'pedidos.detalle': { ambito: 'empresa', permiso: 'pedidos.crear', fn: detallePedido_ },
    'pedidos.guardar': Object.assign({ permiso: 'pedidos.crear', fn: guardarPedidos_ }, e),
    'pedidos.descartar': Object.assign({ permiso: 'pedidos.crear', fn: descartarPedido_ }, e),
    'pedidos.confirmar': Object.assign({ permiso: 'pedidos.confirmar', fn: confirmarPedido_ }, e),
    'pedidos.marcarEnviado': Object.assign({ permiso: 'pedidos.confirmar', fn: marcarPedidoEnviado_ }, e)
  };
}

const CANALES_PEDIDO = ['EMAIL', 'WHATSAPP'];
const PEDIDO_ABIERTO = ['PENDIENTE', 'ERROR'];

/**
 * Número para wa.me: solo dígitos, con código de país. Un número argentino lleva 9 después del 54 y no lleva 0 ni 15.
 * Devuelve null si no se puede resolver sin adivinar (por ejemplo, si falta la característica).
 */
function telefonoWhatsapp_(telefono) {
  const t = String(telefono || '').trim();
  let n = t.replace(/\D/g, '');
  const internacional = /^\+|^00/.test(t);
  if (/^00/.test(t)) n = n.slice(2);
  if (internacional && n.slice(0, 2) !== '54') return n.length >= 8 && n.length <= 15 ? n : null;
  if (n.slice(0, 2) === '54' && n.length > 10) n = n.slice(2);
  if (n.length > 10) n = n.replace(/^9/, '');
  n = n.replace(/^0/, '');
  if (n.length === 12) {
    const area = n.slice(0, 2) === '11' ? 2 : n.slice(3, 5) === '15' ? 3 : n.slice(4, 6) === '15' ? 4 : 0;
    if (area && n.slice(area, area + 2) === '15') n = n.slice(0, area) + n.slice(area + 2);
  }
  return /^[1-9]\d{9}$/.test(n) ? '549' + n : null;
}

/** Destino vigente según la ficha del proveedor. Nunca se toma un destinatario escrito en el pedido. */
function destinoPedido_(proveedor, canal) {
  return canal === 'EMAIL' ? proveedor.email : telefonoWhatsapp_(proveedor.telefono);
}

function textosPedido_(ctx) {
  const base = configInicial_('').compras;
  const c = ctx.config.compras;
  return { introduccion: c.pedidoIntroduccion || base.pedidoIntroduccion, cierre: c.pedidoCierre || base.pedidoCierre };
}

function prepararPedido_(ctx) {
  return {
    textos: textosPedido_(ctx),
    proveedores: ctx.db.filas('Proveedores').filter((p) => p.estado === 'ACTIVO').map((p) => ({
      proveedorId: p.proveedorId, nombre: p.nombre, conCorreo: !!p.email, conWhatsapp: !!telefonoWhatsapp_(p.telefono), telefonoIlegible: !!p.telefono && !telefonoWhatsapp_(p.telefono)
    }))
  };
}

function cantidadPedido_(l) {
  const n = String(l.cantidad).replace('.', ',');
  if (l.presentacionId && l.presentacionId !== ALTERNATIVA) return n + ' × ' + l.presentacionNombre;
  const nombre = normalizar_(l.presentacionNombre);
  if (nombre === 'kilogramo' || nombre === 'kg') return n + ' kg';
  const plural = { unidad: 'unidades', litro: 'litros' }[nombre];
  return n + ' ' + (l.cantidad !== 1 && plural ? plural : l.presentacionNombre.toLowerCase());
}

/** Introducción, productos, retiro (si se cargó) y cierre. */
function mensajePedido_(ctx, pedido, lineas) {
  const completar = (t) => String(t || '').replace(/\{proveedor\}/g, () => pedido.proveedorNombre).replace(/\{empresa\}/g, () => ctx.config.empresa.nombreComercial);
  const productos = lineas.map((l) => '- ' + l.productoNombre + (l.marca ? ' (' + l.marca + ')' : '') + ': ' + cantidadPedido_(l)).join('\n');
  return [completar(pedido.introduccion), productos, completar(pedido.retiro), completar(pedido.cierre)].filter(Boolean).join('\n\n');
}

function lineasPedido_(ctx, pedidoId) {
  return ctx.db.filas('PedidosDetalle').filter((d) => d.pedidoId === pedidoId && d.estado === 'ACTIVO').sort((a, b) => a.linea - b.linea);
}

/** Crea un pedido por proveedor elegido, con sus propios productos (destino.items) o los mismos para todos (items), o corrige uno que todavía no se confirmó. */
function guardarPedidos_(ctx, datos) {
  const previo = datos.pedidoId ? pedidoPara_(ctx, datos.pedidoId, datos.version) : null;
  if (previo && PEDIDO_ABIERTO.indexOf(previo.estado) < 0) fallo_('El pedido ya se confirmó: no se puede modificar.');
  const destinos = lista_(datos.destinos, 'Proveedores', 30);
  if (!destinos.length) fallo_('Elegí al menos un proveedor.');
  if (previo && destinos.length !== 1) fallo_('Un pedido corresponde a un solo proveedor.');
  const base = textosPedido_(ctx);
  const textos = {
    introduccion: texto_(datos.introduccion, 'Introducción', { max: 1000 }) || base.introduccion,
    retiro: texto_(datos.retiro, 'Retiro', { max: 500 }), cierre: texto_(datos.cierre, 'Cierre', { max: 1000 }) || base.cierre
  };
  const vistos = {};
  const pedidos = destinos.map((d) => {
    const lineas = armarLineasPedido_(ctx, objeto_(d, 'Proveedor').items || datos.items);
    const p = ctx.db.porId('Proveedores', d.proveedorId);
    if (!p || p.estado !== 'ACTIVO') fallo_('El proveedor no existe o está inactivo.');
    const canal = uno_(d.canal, CANALES_PEDIDO, 'Canal');
    if (vistos[p.proveedorId + canal]) fallo_('Proveedor repetido: ' + p.nombre + '.');
    vistos[p.proveedorId + canal] = true;
    if (!destinoPedido_(p, canal)) fallo_(p.nombre + (canal === 'EMAIL' ? ' no tiene correo cargado.' : ' no tiene un teléfono válido para WhatsApp. Cargalo con característica, sin 0 ni 15.'));
    const fila = Object.assign({ proveedorId: p.proveedorId, proveedorNombre: p.nombre, canal, estado: 'PENDIENTE', error: null, modificadoEn: ctx.ahora }, textos);
    let pedido;
    if (previo) {
      const antes = lineasPedido_(ctx, previo.pedidoId);
      const resumen = (l) => l.map((x) => [x.productoNombre, x.presentacionNombre, x.cantidad]);
      const viejas = resumen(antes);
      antes.forEach((x) => ctx.tx.actualizar('PedidosDetalle', x.detalleId, { estado: 'REEMPLAZADO' }));
      const textoAntes = { proveedor: previo.proveedorNombre, canal: previo.canal, productos: viejas };
      pedido = ctx.tx.actualizar('Pedidos', previo.pedidoId, Object.assign({ version: previo.version + 1 }, fila));
      ctx.tx.auditar('PEDIDO_MODIFICADO', 'Pedido', pedido.pedidoId, textoAntes, { proveedor: p.nombre, canal, productos: resumen(lineas) });
    } else {
      pedido = ctx.tx.insertar('Pedidos', Object.assign({
        pedidoId: nuevoId_('ped'), numero: siguienteNumero_(ctx, 'pedido'), fecha: ctx.hoy, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId,
        usuarioNombre: ctx.membresia.nombre, version: 1, opId: ctx.tx.meta.opId
      }, fila));
      ctx.tx.auditar('PEDIDO_CREADO', 'Pedido', pedido.pedidoId, null, { numero: pedido.numero, proveedor: p.nombre, canal, productos: lineas.length });
    }
    lineas.forEach((l) => ctx.tx.insertar('PedidosDetalle', Object.assign({ detalleId: nuevoId_('pdd'), pedidoId: pedido.pedidoId, estado: 'ACTIVO' }, l)));
    return { pedidoId: pedido.pedidoId, numero: pedido.numero };
  });
  return { pedidos };
}

function armarLineasPedido_(ctx, lista) {
  const items = lista_(lista, 'Productos', 300);
  if (!items.length) fallo_('Agregá al menos un producto.');
  const usados = {};
  return items.map((it, i) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Línea').productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId, it.pesoUnidad);
    const k = p.productoId + '|' + (pres.presentacionId || '');
    if (usados[k]) fallo_('Producto repetido: ' + p.nombre + '.');
    usados[k] = true;
    return {
      linea: i + 1, productoId: p.productoId, productoNombre: p.nombre, marca: p.marca, presentacionId: pres.presentacionId, presentacionNombre: pres.nombre, factor: pres.factor,
      cantidad: numero_(it.cantidad, 'Cantidad de ' + p.nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 })
    };
  });
}

function pedidoPara_(ctx, pedidoId, version) {
  const p = ctx.db.porId('Pedidos', pedidoId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El pedido no existe.');
  if (version !== p.version) throw new ErrorApp('CONFLICTO', 'El pedido cambió desde que lo abriste. Volvé a revisarlo.');
  return p;
}

function listarPedidos_(ctx, datos) {
  const q = normalizar_(datos.q);
  const filas = filtrarFechas_(ctx.db.filas('Pedidos'), datos).filter((p) => (!datos.estado || (datos.estado === 'ABIERTOS' ? ['ENVIADO', 'DESCARTADO'].indexOf(p.estado) < 0 : p.estado === datos.estado)) &&
    (!q || normalizar_(p.numero + ' ' + p.proveedorNombre).indexOf(q) >= 0)).reverse();
  const r = paginar_(filas, datos);
  r.filas = r.filas.map((p) => ({
    pedidoId: p.pedidoId, numero: p.numero, fecha: p.fecha, proveedorNombre: p.proveedorNombre, canal: p.canal, estado: p.estado, usuarioNombre: p.usuarioNombre, confirmadoPorNombre: p.confirmadoPorNombre
  }));
  return r;
}

/** Cómo quedaría hoy el envío: destino, asunto y texto. */
function envioPedido_(ctx, p) {
  const proveedor = ctx.db.porId('Proveedores', p.proveedorId);
  return {
    destino: (proveedor && proveedor.estado === 'ACTIVO' && destinoPedido_(proveedor, p.canal)) || null,
    asunto: 'Pedido N.º ' + p.numero + ' de ' + ctx.config.empresa.nombreComercial, mensaje: mensajePedido_(ctx, p, lineasPedido_(ctx, p.pedidoId))
  };
}

function enlaceWhatsapp_(destino, mensaje) { return 'https://wa.me/' + destino + '?text=' + encodeURIComponent(mensaje); }

function detallePedido_(ctx, datos) {
  const p = ctx.db.porId('Pedidos', datos.pedidoId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El pedido no existe.');
  // Una vez confirmado se muestra lo que realmente se envió, aunque después cambie la ficha del proveedor.
  const envio = p.mensaje && PEDIDO_ABIERTO.indexOf(p.estado) < 0 ? { destino: p.destino, asunto: p.asunto, mensaje: p.mensaje } : envioPedido_(ctx, p);
  const r = { pedido: Object.assign({}, p), lineas: lineasPedido_(ctx, p.pedidoId), envio };
  if (p.canal === 'EMAIL') r.respuestasA = ctx.config.empresa.email || null;
  if (p.canal === 'WHATSAPP' && p.estado === 'CONFIRMADO' && ctx.puede('pedidos.confirmar')) r.enlace = enlaceWhatsapp_(p.destino, p.mensaje);
  return r;
}

/** Graba en el momento, sin esperar al final de la operación. Se usa para dejar constancia antes de enviar un correo. */
function anotarYa_(ctx, fn) {
  const principal = ctx.tx;
  const tx = new Tx(ctx.db, { opId: Utilities.getUuid(), accion: principal.meta.accion, usuario: ctx.usuario, empresaId: ctx.empresaId, huella: '', ahora: ctx.ahora });
  try { fn(tx); tx.confirmar({}); } finally { ctx.db.tx = principal; }
}

function confirmarPedido_(ctx, datos) {
  const p = pedidoPara_(ctx, datos.pedidoId, datos.version);
  const reenvio = p.estado === 'ENVIANDO' && datos.reintentar === true;
  if (p.estado === 'ENVIANDO' && !reenvio) throw new ErrorApp('ENVIO_INCIERTO', 'No se sabe si el correo del pedido N.º ' + p.numero + ' llegó a salir. Revisá los enviados antes de repetirlo.');
  if (!reenvio && PEDIDO_ABIERTO.indexOf(p.estado) < 0) fallo_('El pedido ya no está pendiente de confirmación.');
  const envio = reenvio ? { destino: p.destino, asunto: p.asunto, mensaje: p.mensaje } : envioPedido_(ctx, p);
  if (!envio.destino) fallo_('El proveedor está inactivo o le falta el ' + (p.canal === 'EMAIL' ? 'correo' : 'teléfono') + '. Corregilo en Proveedores.');
  if (datos.destino !== envio.destino || datos.mensaje !== envio.mensaje) throw new ErrorApp('CONFLICTO', 'El destino o el texto cambiaron desde que lo abriste. Volvé a revisarlo.');
  const confirmado = Object.assign({ confirmadoPor: ctx.usuario.usuarioId, confirmadoPorNombre: ctx.membresia.nombre, confirmadoEn: ctx.ahora, modificadoEn: ctx.ahora, error: null }, envio);
  const constancia = { numero: p.numero, canal: p.canal, destino: envio.destino };

  if (p.canal === 'WHATSAPP') {
    ctx.tx.actualizar('Pedidos', p.pedidoId, Object.assign({ estado: 'CONFIRMADO', version: p.version + 1 }, confirmado));
    ctx.tx.auditar('PEDIDO_CONFIRMADO', 'Pedido', p.pedidoId, null, constancia);
    return { estado: 'CONFIRMADO', enlace: enlaceWhatsapp_(envio.destino, envio.mensaje) };
  }

  // El cupo es el de la cuenta que publicó RUNO y lo comparten todas las empresas.
  if (MailApp.getRemainingDailyQuota() < 1) fallo_('Se agotó el cupo diario de correos de Google. No se envió nada; probá mañana o usá WhatsApp.');
  const pedidoId = p.pedidoId;
  anotarYa_(ctx, (tx) => {
    tx.actualizar('Pedidos', pedidoId, Object.assign({ estado: 'ENVIANDO', version: p.version + 1 }, confirmado));
    tx.auditar('PEDIDO_CONFIRMADO', 'Pedido', pedidoId, null, constancia);
  });
  const correo = { to: envio.destino, subject: envio.asunto, body: envio.mensaje, name: ctx.config.empresa.nombreComercial };
  if (ctx.config.empresa.email) correo.replyTo = ctx.config.empresa.email;
  let error = null;
  try { MailApp.sendEmail(correo); } catch (err) {
    console.error('Correo del pedido ' + pedidoId + ': ' + err);
    error = 'Google rechazó el envío. Revisá la dirección del proveedor y volvé a confirmarlo.';
  }
  ctx.tx.actualizar('Pedidos', pedidoId, Object.assign({ version: p.version + 1, modificadoEn: ctx.ahora }, error ? { estado: 'ERROR', error } : { estado: 'ENVIADO', enviadoEn: ctx.ahora }));
  ctx.tx.auditar(error ? 'PEDIDO_NO_ENVIADO' : 'PEDIDO_ENVIADO', 'Pedido', pedidoId, null, Object.assign({}, constancia, error ? { error } : null));
  return { estado: error ? 'ERROR' : 'ENVIADO', error };
}

/** Lo declara la persona: en WhatsApp siempre, y en un correo solo si quedó la duda. */
function marcarPedidoEnviado_(ctx, datos) {
  const p = pedidoPara_(ctx, datos.pedidoId, datos.version);
  if (['CONFIRMADO', 'ENVIANDO'].indexOf(p.estado) < 0) fallo_('El pedido no está esperando que se marque como enviado.');
  ctx.tx.actualizar('Pedidos', p.pedidoId, { estado: 'ENVIADO', enviadoEn: ctx.ahora, version: p.version + 1, modificadoEn: ctx.ahora });
  ctx.tx.auditar('PEDIDO_ENVIADO', 'Pedido', p.pedidoId, null, { numero: p.numero, canal: p.canal, destino: p.destino, marcadoAMano: true });
  return { estado: 'ENVIADO' };
}

function descartarPedido_(ctx, datos) {
  const p = pedidoPara_(ctx, datos.pedidoId, datos.version);
  if (['ENVIADO', 'DESCARTADO'].indexOf(p.estado) >= 0) fallo_('El pedido ya está cerrado.');
  if (p.estado !== 'PENDIENTE') exigir_(ctx, 'pedidos.confirmar');
  const antes = p.estado;
  ctx.tx.actualizar('Pedidos', p.pedidoId, { estado: 'DESCARTADO', version: p.version + 1, modificadoEn: ctx.ahora });
  ctx.tx.auditar('PEDIDO_DESCARTADO', 'Pedido', p.pedidoId, { estado: antes }, { numero: p.numero });
  return {};
}
