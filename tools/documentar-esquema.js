/** Genera docs/ESQUEMA.md desde src/server/Esquema.js, para que la documentación no se desactualice. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const raiz = path.join(__dirname, '..');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(raiz, 'src/server/Esquema.js'), 'utf8') + ';this.C = TABLAS_CENTRAL; this.E = TABLAS_EMPRESA; this.V = VERSION_ESQUEMA;', ctx);

const PROPOSITO = {
  Empresas: 'Comercios registrados y la planilla de cada uno. `estado`: CREANDO, ACTIVA, INACTIVA.', Usuarios: 'Personas. `googleSub` es el identificador permanente de su cuenta de Google.',
  Membresias: 'Qué usuario accede a qué empresa, con qué rol y qué permisos sumados o quitados.', Sesiones: 'Sesiones emitidas. `sesionId` es el hash del token; el token nunca se guarda.',
  Operaciones: 'Marca de idempotencia: una fila por escritura confirmada, con su resultado.', Auditoria: 'Quién hizo qué, con valores anteriores y posteriores. La escribe solo el servidor.', Esquema: 'Versión de la estructura.',
  Config: 'Parámetros de la empresa en JSON.', Contadores: 'Última numeración de ventas, cobros, ingresos y códigos internos.', Categorias: 'Categorías y subcategorías (`padreId`, un nivel).',
  Productos: 'Maestro. `costo` y `precio` son por unidad base; vacío = pendiente de cargar. `kgPorUnidad` permite operar por pieza lo que se lleva por kg y al revés. `revisar` = motivo por el que falta validarlo. `codigoBarras` quedó de la 0.3.0: hoy se usa CodigosBarras. Las planillas anteriores a la 2.4.0 conservan `stockSeguridad`, `puntoReposicion` y `stockObjetivo`, sin uso: se calculan.', Presentaciones: 'Packs, cajas y bultos. `factor` = unidades base que contiene. `precio` vacío = precio base × factor.',
  Stock: 'Saldo por producto, en unidad base. Siempre igual a la suma de MovStock.', MovStock: 'Movimientos. `cantidadBase` lleva signo. No se modifica ni borra.',
  Clientes: 'Clientes registrados. `limiteCredito` vacío = sin límite.', SaldosClientes: 'Saldo de cuenta corriente; positivo = debe.', MovCuentaCorriente: 'Cargos y pagos con signo y saldo posterior.',
  Ventas: 'Cabecera. `cobrado` y `pendiente` son los del momento de la venta. `origen`: RUNO, EXTERNO_CSV o API_EXTERNA. `estado_fiscal`: NO_FISCAL, PENDIENTE_ARCA, FACTURADO, RECHAZADO u OBSERVADO. `solo_registro`: importada sin mover stock ni dinero.',
  Promociones: 'Por cantidad, segunda unidad y combos. `componentes`: JSON con los productos del combo.', PreciosCliente: 'Precio especial por cliente, producto y presentación.', Arqueos: 'Comparación entre saldo esperado y contado, por medio.',
  VentasDetalle: 'Líneas con precio, descuentos y costo congelados. `neto` ya descuenta el global repartido.', Cobros: 'Cobros de cuenta corriente.', Pagos: 'Un registro por medio de pago de cada venta o cobro.',
  MovDinero: 'Ingresos y egresos con signo, por medio de pago y con referencia a su origen.', Importaciones_Ventas: 'Un lote por archivo. `total_filas` cuenta filas; `importadas`, `omitidas_duplicadas` y `con_error`, comprobantes. `estado`: PREVISUALIZADA, APLICADA, PARCIAL o ANULADA. `detalle_filas`: JSON con lo que no se importó y por qué.',
  Alias_Productos_Externos: 'Código o nombre de otro sistema y el producto que le corresponde. `factor_conversion` = unidades base por cada `unidad_externa`.',
  Config_Fiscal_Futura: 'Datos previstos para facturar. No activan nada. `proveedor_api_fiscal` está vacío hasta contratar uno.',
  Gastos: 'Gastos operativos. Con `refTipo` INGRESO es el flete u otro adicional de una compra: ya salió de la caja con ella.', Retiros: 'Retiros de socios, separados de los gastos.', Aportes: 'Una fila por socio; `grupoId` une las partes de un mismo aporte.',
  CodigosBarras: 'Uno a muchos por producto. Cada lectura suma `cantidad` × factor de la presentación. `origen`: FABRICANTE o INTERNO.',
  Lotes: 'Solo de productos con control de vencimiento. `saldo` en unidad base.', MovLotes: 'Entradas y salidas de cada lote, con signo.',
  Proveedores: 'Proveedores registrados. `diasEntrega`: días hábiles de reposición; vacío = el valor general.', MovProveedores: 'Cuenta de cada proveedor; positivo aumenta lo que se le debe.',
  Ingresos: 'Cabecera de compra. `recepcion`: PENDIENTE, PARCIAL, COMPLETA o CERRADA (con faltantes).', IngresosDetalle: 'Líneas. `costoFinalBase` = (importe − descuento) ÷ cantidad en unidad base.',
  Pedidos: 'Pedido a un proveedor. No mueve stock ni dinero. `estado`: PENDIENTE, CONFIRMADO (WhatsApp, falta enviarlo), ENVIANDO (correo con resultado incierto), ERROR, ENVIADO o DESCARTADO. `destino`, `asunto` y `mensaje`: lo que confirmó el dueño.', PedidosDetalle: 'Productos del pedido. `estado`: ACTIVO o REEMPLAZADO (corregido antes de confirmar).',
  Recepciones: 'Cada llegada de mercadería, con su lote.', Respaldos: 'Copias hechas, con su verificación.'
};
const seccion = (titulo, tablas) => '## ' + titulo + '\n\n' + Object.entries(tablas).map(([t, cols]) => {
  if (!PROPOSITO[t]) throw new Error('Falta documentar ' + t);
  return '### ' + t + '\n\n' + PROPOSITO[t] + '\n\n`' + cols.join('` · `') + '`\n';
}).join('\n');
fs.writeFileSync(path.join(raiz, 'docs/ESQUEMA.md'), `# Esquema de datos (versión ${ctx.V})

Generado con \`npm run esquema\`. La primera columna de cada hoja es su identificador.

Convenciones: fechas comerciales \`AAAA-MM-DD\` en la zona de la empresa; \`fechaHora\` en ISO UTC; importes en pesos con hasta 2 decimales (se calculan en centavos); cantidades con hasta 3 decimales. Celda vacía = dato no informado, nunca cero.

No ordenar, filtrar destructivamente ni editar a mano las hojas: el sistema valida saldos y numeraciones que una edición manual rompería.

${seccion('Planilla central', ctx.C)}
${seccion('Planilla de cada empresa', ctx.E)}`);
