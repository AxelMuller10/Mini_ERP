/** Catálogo de permisos y valores por rol. El servidor es el único que decide. */
const PERMISOS = {
  'productos.ver': 'Ver productos, precios y stock',
  'productos.editar': 'Crear y editar productos y categorías',
  'precios.editar': 'Cambiar precios de venta',
  'promociones.editar': 'Crear y editar promociones y combos',
  'costos.ver': 'Ver costos y márgenes',
  'costos.editar': 'Cambiar costos',
  'stock.ajustar': 'Ajustar inventario',
  'clientes.ver': 'Ver clientes y cuentas corrientes',
  'clientes.editar': 'Crear y editar clientes',
  'clientes.credito': 'Definir límites de crédito',
  'ventas.ver': 'Ver ventas',
  'ventas.crear': 'Registrar ventas',
  'ventas.descuentoExtra': 'Superar el descuento máximo',
  'ventas.anular': 'Anular ventas',
  'cobros.crear': 'Registrar cobros',
  'cobros.anular': 'Anular cobros',
  'caja.ver': 'Ver movimientos de dinero',
  'caja.operar': 'Arquear y mover dinero entre medios',
  'gastos.gestionar': 'Registrar, ver y anular gastos',
  'retiros.gestionar': 'Registrar, ver y anular retiros de socios',
  'usuarios.administrar': 'Administrar usuarios y permisos',
  'config.administrar': 'Configurar la empresa',
  'auditoria.ver': 'Consultar la auditoría'
};

const ROLES = {
  ADMINISTRADOR: Object.keys(PERMISOS),
  OPERADOR: ['productos.ver', 'clientes.ver', 'clientes.editar', 'ventas.ver', 'ventas.crear', 'cobros.crear']
};

function permisosDe_(membresia) {
  const base = ROLES[membresia.rol];
  if (!base) return [];
  if (membresia.rol === 'ADMINISTRADOR') return base.slice();
  const extra = JSON.parse(membresia.permisosExtra || '[]');
  const quitados = JSON.parse(membresia.permisosQuitados || '[]');
  return Object.keys(PERMISOS).filter((p) => (base.indexOf(p) >= 0 || extra.indexOf(p) >= 0) && quitados.indexOf(p) < 0);
}
