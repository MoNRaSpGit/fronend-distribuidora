import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Boleta } from "./components/Boleta";
import { ComisionPanel } from "./components/ComisionPanel";
import { IncomePanel, loadMargin, saveMargin } from "./components/IncomePanel";
import { MonthSales } from "./components/MonthSales";
import { ConfirmModal } from "./components/ConfirmModal";
import { GestionClientesModal } from "./components/GestionClientesModal";
import { OrderCard } from "./components/OrderCard";
import { PedidoEditor } from "./components/PedidoEditor";
import { PrintSheet } from "./components/PrintSheet";
import { ProductosPanel } from "./components/ProductosPanel";
import { SellerWeekChart, type SellerWeekBucket } from "./components/SellerWeekChart";
import { WeekChart } from "./components/WeekChart";
import { deleteOrder, fetchAllOrders, fetchOrders, invoiceOrder } from "./distribuidora.client";
import { errorMessage, formatInvoiceNumber, formatMoney } from "./distribuidora.shared";
import type { Order, OrderStatus, Role } from "./distribuidora.types";

interface Props {
  // Matías (admin) ve todo. Valentina (vendedor) solo Pendientes y
  // Ventas (02/11/2026, pedido explicito: "no va a facturar las
  // boletas") -- Facturados, Historial, Productos y Clientes son cosas
  // de oficina que no le tocan.
  role: Role;
  // Nombre de quien esta logueado (02/11/2026, pedido explicito): un
  // vendedor en Pendientes/Ventas solo ve SUS pedidos, no los de todos.
  currentUserName: string;
}

// Colores de la grafica de Ventas del admin: el admin es azul, el resto
// (Valentina, y quien se agregue despues) va tomando el siguiente color.
const SELLER_COLORS = ["#2563eb", "#dc2626", "#d97706", "#7c3aed", "#059669"];

const REFRESH_MS = 20000;

// Pestañas nuevas (14/10/2026, pedido explicito): "Ventas" (las de hoy, con
// el total) e "Historial" (eligiendo una fecha). Cuentan TODOS los pedidos,
// pendientes y facturados -- un pedido ya es una venta aunque la oficina
// todavia no le haya generado boleta.
type Section = OrderStatus | "productos" | "ventas" | "historial" | "comision";

const SECTION_LABELS: Record<Section, string> = {
  pendiente: "Pendientes",
  facturado: "Facturados",
  ventas: "Ventas",
  historial: "Historial",
  productos: "Productos",
  comision: "Comisión"
};

// Clave de fecha en el dia local del dispositivo (Montevideo en la
// practica), para agrupar pedidos por dia sin importar la hora exacta.
function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function toLocalDateKey(iso: string) {
  return dateKey(new Date(iso));
}

// Mascara del input de Historial: el cliente pidio el formato "04/06/27"
// (dia/mes/año de 2 digitos), tipeado a mano -- mismo patron que el input
// de fecha de Juez, separando el texto que se ve (siempre arrancando
// vacio) del valor aplicado.
function formatHistorialDraft(rawValue: string) {
  const digits = rawValue.replace(/\D/g, "").slice(0, 6);
  if (digits.length > 4) return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 6)}`;
  if (digits.length > 2) return `${digits.slice(0, 2)}/${digits.slice(2, 4)}`;
  return digits;
}

const WEEKDAY_LABELS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

type DayBucket = { key: string; label: string; count: number; total: number; isToday: boolean };

// Grafica semanal de Ventas (14/10/2026, pedido explicito): de lunes a
// hoy, cuantos pedidos entraron cada dia. No proyecta los dias que
// todavia no llegaron (si hoy es miercoles, solo muestra lun/mar/mie).
function buildWeekBuckets(allOrders: Order[]): DayBucket[] {
  const today = new Date();
  const isoWeekday = (today.getDay() + 6) % 7; // lunes=0 ... domingo=6
  const monday = new Date(today);
  monday.setDate(today.getDate() - isoWeekday);
  const todayKey = dateKey(today);

  const buckets: DayBucket[] = [];
  for (let i = 0; i <= isoWeekday; i++) {
    const date = new Date(monday);
    date.setDate(monday.getDate() + i);
    const key = dateKey(date);
    const dayOrders = allOrders.filter((order) => toLocalDateKey(order.createdAt) === key);
    buckets.push({
      key,
      label: WEEKDAY_LABELS[i],
      count: dayOrders.length,
      total: dayOrders.reduce((sum, order) => sum + Number(order.total), 0),
      isToday: key === todayKey
    });
  }
  return buckets;
}

function historialDigitsToDateKey(digits: string): string | null {
  if (digits.length !== 6) return null;
  const day = Number(digits.slice(0, 2));
  const month = Math.min(Math.max(Number(digits.slice(2, 4)), 1), 12);
  const year = 2000 + Number(digits.slice(4, 6));
  const daysInMonth = new Date(year, month, 0).getDate();
  const clampedDay = Math.min(Math.max(day, 1), daysInMonth);
  return `${year}-${String(month).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

// La pantalla de la oficina: ve los pedidos que van mandando desde la
// calle, abre uno y lo pasa a boleta (queda numerada y lista para
// imprimir). Tambien da de alta clientes y, en la pestaña Productos,
// agrega y edita el catalogo.
export function OficinaPage({ role, currentUserName }: Props) {
  const isAdmin = role === "admin";
  const [section, setSection] = useState<Section>("pendiente");
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Order | null>(null);
  const [invoicing, setInvoicing] = useState(false);
  // Pedido pendiente que se esta editando (pantalla aparte), si hay.
  const [editing, setEditing] = useState<Order | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  // Pedido que se pidio eliminar y espera la confirmacion en el modal.
  const [confirmDelete, setConfirmDelete] = useState<Order | null>(null);
  const [deleteError, setDeleteError] = useState("");
  // Pedido que se dejo apretado en la lista: muestra sus opciones.
  const [optionsFor, setOptionsFor] = useState<Order | null>(null);
  const [showClientManager, setShowClientManager] = useState(false);  const [notice, setNotice] = useState("");
  // Menu hamburguesa (19/10/2026, pedido explicito): en el celular las 5
  // pestañas + los botones de accion no entraban prolijo en una fila, se
  // desarmaban. Se esconden detras de este boton, solo en pantallas chicas
  // (ver .toolbar-hamburger / .toolbar-collapsible en el CSS).
  const [menuOpen, setMenuOpen] = useState(false);

  // Ventas / Historial (14/10/2026): todos los pedidos, sin filtrar por
  // estado, para calcular el total del dia o de la fecha elegida.
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [allOrdersLoading, setAllOrdersLoading] = useState(false);
  const [allOrdersError, setAllOrdersError] = useState("");
  // Fecha de Historial: arranca vacia a proposito (pedido explicito: "al
  // principio sale en blanco, el tiene que poner la fecha").
  const [historialDigits, setHistorialDigits] = useState("");

  // Un vendedor (Valentina) en Ventas/Pendientes solo ve SUS pedidos, no
  // los de todos (02/11/2026, pedido explicito). El admin (Matías) ve
  // todo -- esa es la base de la grafica por vendedor, mas abajo.
  const ownOrders = useMemo(
    () => (isAdmin ? allOrders : allOrders.filter((order) => order.soldBy === currentUserName)),
    [allOrders, isAdmin, currentUserName]
  );

  const todayOrders = useMemo(() => {
    const todayKey = toLocalDateKey(new Date().toISOString());
    return ownOrders.filter((order) => toLocalDateKey(order.createdAt) === todayKey);
  }, [ownOrders]);
  const todayTotal = useMemo(() => todayOrders.reduce((sum, order) => sum + Number(order.total), 0), [todayOrders]);
  const weekBuckets = useMemo(() => buildWeekBuckets(ownOrders), [ownOrders]);
  // Ventas del admin (04/12/2026): Día / Semana / Mes y el % de ganancia (editable dejando apretado).
  const [ventasPeriod, setVentasPeriod] = useState<"dia" | "semana" | "mes">("dia");
  const [margin, setMargin] = useState(loadMargin);
  function changeMargin(next: number) {
    setMargin(next);
    saveMargin(next);
  }
  const weekTotal = useMemo(() => weekBuckets.reduce((sum, bucket) => sum + bucket.total, 0), [weekBuckets]);

  // Grafica del admin: una barra por vendedor y por dia (azul Matías,
  // rojo Valentina, etc.) en vez de la linea unica de arriba.
  const sellerWeekBuckets: SellerWeekBucket[] = useMemo(() => {
    if (!isAdmin) return [];
    const names = [currentUserName, ...new Set(allOrders.map((order) => order.soldBy).filter((name): name is string => !!name && name !== currentUserName))];
    const sellers = names.map((name, index) => ({ name, color: SELLER_COLORS[index % SELLER_COLORS.length] }));
    return weekBuckets.map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      isToday: bucket.isToday,
      bySeller: sellers.map((seller) => ({
        name: seller.name,
        color: seller.color,
        total: allOrders
          .filter((order) => order.soldBy === seller.name && toLocalDateKey(order.createdAt) === bucket.key)
          .reduce((sum, order) => sum + Number(order.total), 0)
      }))
    }));
  }, [isAdmin, allOrders, currentUserName, weekBuckets]);
  const sellerLegend = useMemo(
    () =>
      sellerWeekBuckets[0]?.bySeller.map((seller) => ({ name: seller.name, color: seller.color })) ?? [],
    [sellerWeekBuckets]
  );

  // Pedido explicito (15/10/2026): "en los pedidos pendientes que no
  // esten facturados, que solo salgan los del dia de hoy... si queremos
  // ver pedidos viejos vamos al Historial" -- Pendientes no acumula mas
  // pedidos de dias anteriores; para eso ya esta Historial con su propio
  // filtro de fecha. Facturados no se toca (sigue mostrando todo).
  // Un vendedor ademas solo ve sus propios pedidos (02/11/2026).
  const visibleOrders = useMemo(() => {
    const base = isAdmin ? orders : orders.filter((order) => order.soldBy === currentUserName);
    if (section !== "pendiente") return base;
    const todayKey = toLocalDateKey(new Date().toISOString());
    return base.filter((order) => toLocalDateKey(order.createdAt) === todayKey);
  }, [orders, section, isAdmin, currentUserName]);

  const historialDateKey = historialDigitsToDateKey(historialDigits);
  const historialOrders = useMemo(
    () => (historialDateKey ? allOrders.filter((order) => toLocalDateKey(order.createdAt) === historialDateKey) : null),
    [allOrders, historialDateKey]
  );
  const historialTotal = useMemo(
    () => (historialOrders ? historialOrders.reduce((sum, order) => sum + Number(order.total), 0) : 0),
    [historialOrders]
  );

  // Modo "Imprimir varias" de Facturados: boletas tildadas para imprimir
  // de a dos por hoja.
  const [selecting, setSelecting] = useState(false);
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  // Boletas mandadas a imprimir (mientras esta abierto el cuadro de impresion).
  const [printJob, setPrintJob] = useState<Order[] | null>(null);
  // Cambia en cada impresion: obliga a armar las hojas de cero aunque la
  // anterior no haya avisado que termino (algunos celulares no avisan).
  const [printRun, setPrintRun] = useState(0);
  const handlePrintDone = useCallback(() => setPrintJob(null), []);

  function startPrint(toPrint: Order[]) {
    setPrintRun((run) => run + 1);
    setPrintJob(toPrint);
  }

  // Cada cambio de refreshTick vuelve a pedir la lista.
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (section !== "pendiente" && section !== "facturado") return;
    let cancelled = false;
    fetchOrders(section)
      .then((result) => {
        if (cancelled) return;
        setOrders(result);
        setError("");
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, "No se pudieron cargar los pedidos."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, refreshTick]);

  // Ventas e Historial comparten la misma lista completa de pedidos.
  // Solo se muestra "Cargando..." la primera vez: antes el refresco
  // automatico (cada REFRESH_MS) volvia a poner loading=true y la lista
  // entera desaparecia y reaparecia cada 20 segundos (pedido explicito,
  // 14/10/2026, reportado como "se refresca la pantalla cada tanto").
  const loadedAllOrdersOnceRef = useRef(false);
  useEffect(() => {
    if (section !== "ventas" && section !== "historial" && section !== "comision") return;
    let cancelled = false;
    if (!loadedAllOrdersOnceRef.current) setAllOrdersLoading(true);
    fetchAllOrders()
      .then((result) => {
        if (cancelled) return;
        setAllOrders(result);
        setAllOrdersError("");
      })
      .catch((err) => {
        if (!cancelled) setAllOrdersError(errorMessage(err, "No se pudieron cargar las ventas."));
      })
      .finally(() => {
        if (!cancelled) {
          setAllOrdersLoading(false);
          loadedAllOrdersOnceRef.current = true;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [section, refreshTick]);

  // Se refresca solo: los pedidos de la calle van apareciendo sin que
  // la oficina tenga que recargar la pagina.
  useEffect(() => {
    const intervalId = setInterval(() => setRefreshTick((tick) => tick + 1), REFRESH_MS);
    return () => clearInterval(intervalId);
  }, []);

  function stopSelecting() {
    setSelecting(false);
    setCheckedIds([]);
  }

  function toggleChecked(orderId: number) {
    setCheckedIds((current) => (current.includes(orderId) ? current.filter((id) => id !== orderId) : [...current, orderId]));
  }

  // Se imprimen en orden de numero de boleta, sin importar el orden en
  // que se tildaron.
  function printChecked() {
    const toPrint = orders
      .filter((order) => checkedIds.includes(order.id))
      .sort((a, b) => (a.invoiceNumber ?? 0) - (b.invoiceNumber ?? 0));
    if (toPrint.length > 0) startPrint(toPrint);
  }

  function changeSection(nextSection: Section) {
    setNotice("");
    stopSelecting();
    setMenuOpen(false);
    if (nextSection === section) return;
    if (nextSection === "pendiente" || nextSection === "facturado") {
      setLoading(true);
      setOrders([]);
    }
    setSection(nextSection);
  }

  async function handleInvoice() {
    if (!selected || invoicing) return;
    setInvoicing(true);
    setError("");
    try {
      setSelected(await invoiceOrder(selected.id));
      setRefreshTick((tick) => tick + 1);
    } catch (err) {
      setError(errorMessage(err, "No se pudo generar la boleta."));
    } finally {
      setInvoicing(false);
    }
  }

  // Solo los pedidos pendientes se pueden editar o eliminar: uno ya
  // facturado tiene numero de boleta y no se toca.
  function askDelete(order: Order) {
    setDeleteError("");
    setConfirmDelete(order);
  }

  // Se llama recien cuando se confirma en el modal. Si falla, el modal
  // queda abierto mostrando el motivo.
  async function handleDelete(order: Order) {
    if (deletingId !== null) return;
    setDeletingId(order.id);
    setDeleteError("");
    try {
      await deleteOrder(order.id, order.status === "facturado");
      setOrders((current) => current.filter((item) => item.id !== order.id));
      setSelected(null);
      setConfirmDelete(null);
      setNotice(`Pedido N.º ${order.id} eliminado.`);
    } catch (err) {
      setDeleteError(errorMessage(err, "No se pudo eliminar el pedido."));
    } finally {
      setDeletingId(null);
      setRefreshTick((tick) => tick + 1);
    }
  }

  function renderDeleteModal() {
    if (!confirmDelete) return null;
    const invoiced = confirmDelete.status === "facturado" && confirmDelete.invoiceNumber !== null;
    return (
      <ConfirmModal
        title={invoiced ? "¿Eliminar la boleta?" : "¿Eliminar el pedido?"}
        message={
          invoiced
            ? `Boleta ${formatInvoiceNumber(confirmDelete.invoiceNumber!)} de ${confirmDelete.clientName}, por ${formatMoney(confirmDelete.total)}. Ya está generada: se borra el pedido y su boleta. No se puede deshacer.`
            : `Pedido N.º ${confirmDelete.id} de ${confirmDelete.clientName}, por ${formatMoney(confirmDelete.total)}. No se puede deshacer.`
        }
        confirmLabel="Sí, eliminar"
        busyLabel="Eliminando…"
        danger
        busy={deletingId !== null}
        error={deleteError}
        onConfirm={() => handleDelete(confirmDelete)}
        onCancel={() => setConfirmDelete(null)}
      />
    );
  }

  // Las opciones que salen al dejar apretado un pedido de la lista.
  function renderOptionsModal() {
    if (!optionsFor) return null;
    const order = optionsFor;
    const pending = order.status === "pendiente";
    const close = () => setOptionsFor(null);
    return (
      <div className="modal-backdrop" onClick={close}>
        <div className="modal options-modal" role="menu" onClick={(event) => event.stopPropagation()}>
          <h2>{order.clientName}</h2>
          <p className="confirm-message">
            {order.invoiceNumber !== null ? `Boleta ${formatInvoiceNumber(order.invoiceNumber)}` : `Pedido N.º ${order.id}`} ·{" "}
            {formatMoney(order.total)}
            {order.soldBy ? ` · vendió ${order.soldBy}` : ""}
          </p>
          <button
            type="button"
            className="button button-secondary button-block"
            onClick={() => {
              close();
              setSelected(order);
            }}
          >
            {pending ? "Abrir pedido" : "Abrir boleta"}
          </button>
          <button
            type="button"
            className="button button-secondary button-block"
            onClick={() => {
              close();
              setEditing(order);
            }}
          >
            {pending ? "Editar" : "Editar boleta"}
          </button>
          <button
            type="button"
            className="button button-danger button-block"
            onClick={() => {
              close();
              askDelete(order);
            }}
          >
            Eliminar
          </button>
          <button type="button" className="button button-secondary button-block" onClick={close}>
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  if (editing) {
    return (
      <PedidoEditor
        order={editing}
        onCancel={() => setEditing(null)}
        onSaved={(saved) => {
          setEditing(null);
          setSelected(saved);
          setRefreshTick((tick) => tick + 1);
        }}
      />
    );
  }

  if (selected) {
    const facturado = selected.status === "facturado";
    return (
      <section>
        <div className="toolbar no-print">
          <button type="button" className="button button-secondary" onClick={() => setSelected(null)}>
            ← Volver
          </button>
          {facturado ? (
            <div className="toolbar-actions">
              <button type="button" className="button button-secondary" onClick={() => setEditing(selected)}>
                Editar boleta
              </button>
              <button type="button" className="button button-primary" onClick={() => startPrint([selected])}>
                Imprimir boleta
              </button>
            </div>
          ) : (
            <div className="toolbar-actions">
              <button
                type="button"
                className="button button-danger"
                onClick={() => askDelete(selected)}
                disabled={deletingId !== null}
              >
                Eliminar
              </button>
              <button type="button" className="button button-secondary" onClick={() => setEditing(selected)}>
                Editar
              </button>
              {isAdmin && (
                <button type="button" className="button button-primary" onClick={handleInvoice} disabled={invoicing}>
                  {invoicing ? "Generando…" : "Generar boleta"}
                </button>
              )}
            </div>
          )}
        </div>
        {error && <p className="message message-error no-print">{error}</p>}
        <Boleta order={selected} />
        {renderDeleteModal()}
        {printJob && <PrintSheet key={printRun} orders={printJob} onDone={handlePrintDone} />}
      </section>
    );
  }

  return (
    <section>
      <div className="toolbar">
        <button
          type="button"
          className="toolbar-hamburger"
          onClick={() => setMenuOpen((current) => !current)}
          aria-expanded={menuOpen}
        >
          <span className="toolbar-hamburger-icon">☰</span> {SECTION_LABELS[section]}
        </button>

        <div className={menuOpen ? "toolbar-collapsible is-open" : "toolbar-collapsible"}>
          <div className="segmented">
            <button type="button" className={section === "pendiente" ? "is-active" : ""} onClick={() => changeSection("pendiente")}>
              Pendientes
            </button>
            {isAdmin && (
              <button type="button" className={section === "facturado" ? "is-active" : ""} onClick={() => changeSection("facturado")}>
                Facturados
              </button>
            )}
            <button type="button" className={section === "ventas" ? "is-active" : ""} onClick={() => changeSection("ventas")}>
              Ventas
            </button>
            {isAdmin && (
              <button type="button" className={section === "historial" ? "is-active" : ""} onClick={() => changeSection("historial")}>
                Historial
              </button>
            )}
            {isAdmin && (
              <button type="button" className={section === "productos" ? "is-active" : ""} onClick={() => changeSection("productos")}>
                Productos
              </button>
            )}
            {isAdmin && (
              <button type="button" className={section === "comision" ? "is-active" : ""} onClick={() => changeSection("comision")}>
                Comisión
              </button>
            )}
          </div>
          {(section === "pendiente" || section === "facturado") && (
            <div className="toolbar-actions">
              {section === "facturado" && orders.length > 0 && !selecting && (
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    setSelecting(true);
                    setMenuOpen(false);
                  }}
                >
                  Imprimir varias
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    setShowClientManager(true);
                    setMenuOpen(false);
                  }}
                >
                  Clientes
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {section === "productos" && <ProductosPanel />}
      {section === "ventas" && renderVentas()}
      {section === "historial" && renderHistorial()}
      {section === "comision" && <ComisionPanel allOrders={allOrders} loading={allOrdersLoading} error={allOrdersError} />}
      {(section === "pendiente" || section === "facturado") && renderOrders()}

      {renderOptionsModal()}
      {renderDeleteModal()}
      {printJob && <PrintSheet key={printRun} orders={printJob} onDone={handlePrintDone} />}

      {showClientManager && (
        <GestionClientesModal
          onClose={() => setShowClientManager(false)}
          onSaved={(client) => {
            setShowClientManager(false);
            setNotice(`Cliente "${client.name}" guardado.`);
          }}
        />
      )}
    </section>
  );

  function renderOrders() {
    return (
      <>
        {notice && <p className="message message-ok">{notice}</p>}
        {error && <p className="message message-error">{error}</p>}
        {loading && <p className="message">Cargando pedidos…</p>}
        {!loading && !error && visibleOrders.length === 0 && (
          <p className="message">
            {section === "pendiente"
              ? "No hay pedidos pendientes de hoy. Cuando un vendedor mande uno, aparece acá. (Los de otros días están en Historial)."
              : "Todavía no hay boletas."}
          </p>
        )}

        {visibleOrders.length > 0 && !selecting && <p className="hint">Dejá apretado un pedido para ver las opciones (eliminar, abrir…).</p>}
        {selecting && (
          <p className="hint">Tocá las boletas que querés imprimir. Salen de a dos por hoja, una arriba y otra abajo.</p>
        )}

        <ul className="card-list">
          {visibleOrders.map((order) => (
            <li key={order.id} className="order-item">
              <OrderCard
                order={order}
                onOpen={() => setSelected(order)}
                onLongPress={() => setOptionsFor(order)}
                selecting={selecting}
                checked={checkedIds.includes(order.id)}
                onToggle={() => toggleChecked(order.id)}
              />
              {order.status === "pendiente" && (
                <div className="order-item-actions">
                  <button type="button" className="button button-secondary" onClick={() => setEditing(order)}>
                    Editar
                  </button>
                  <button
                    type="button"
                    className="button button-danger"
                    onClick={() => askDelete(order)}
                    disabled={deletingId !== null}
                  >
                    Eliminar
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>

        {selecting && (
          <div className="bottom-bar">
            <div>
              <span className="card-detail">
                {checkedIds.length === 0
                  ? "Ninguna tildada"
                  : `${checkedIds.length} boleta(s) · ${Math.ceil(checkedIds.length / 2)} hoja(s) o más`}
              </span>
              <button type="button" className="link-button" onClick={() => setCheckedIds(orders.map((order) => order.id))}>
                Tildar todas
              </button>
            </div>
            <div className="toolbar-actions">
              <button type="button" className="button button-secondary" onClick={stopSelecting}>
                Cancelar
              </button>
              <button type="button" className="button button-primary" onClick={printChecked} disabled={checkedIds.length === 0}>
                Imprimir
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  function renderOrderList(list: Order[]) {
    return (
      <ul className="card-list">
        {list.map((order) => (
          <li key={order.id} className="order-item">
            <OrderCard order={order} onOpen={() => setSelected(order)} onLongPress={() => {}} />
          </li>
        ))}
      </ul>
    );
  }

  function renderWeekChart() {
    return isAdmin ? <SellerWeekChart buckets={sellerWeekBuckets} sellers={sellerLegend} /> : <WeekChart buckets={weekBuckets} />;
  }

  function renderVentas() {
    return (
      <>
        {allOrdersError && <p className="message message-error">{allOrdersError}</p>}
        {allOrdersLoading && <p className="message">Cargando ventas…</p>}
        {!allOrdersLoading && !allOrdersError && (
          <>
            {/* Panel de control (04/12/2026): el admin elige Día / Semana / Mes y ve ingresos y ganancia. */}
            {isAdmin ? (
              <div className="segmented period-switch" role="group" aria-label="Período">
                {([
                  ["dia", "Día"],
                  ["semana", "Semana"],
                  ["mes", "Mes"]
                ] as const).map(([key, text]) => (
                  <button key={key} type="button" className={ventasPeriod === key ? "is-active" : ""} onClick={() => setVentasPeriod(key)}>
                    {text}
                  </button>
                ))}
              </div>
            ) : null}
            {isAdmin && ventasPeriod === "mes" ? <MonthSales margin={margin} onMarginChange={changeMargin} /> : null}
            {isAdmin && ventasPeriod === "semana" ? (
              <IncomePanel label="Ingresos de la semana" total={weekTotal} sub={{ label: "Hoy", total: todayTotal }} margin={margin} onMarginChange={changeMargin} />
            ) : null}
            {isAdmin && ventasPeriod === "dia" ? <IncomePanel label="Ingresos de hoy" total={todayTotal} margin={margin} onMarginChange={changeMargin} /> : null}
            {!isAdmin || ventasPeriod === "semana" ? renderWeekChart() : null}
            {!isAdmin || ventasPeriod === "dia" ? (
              <>
                <p className="message message-ok">
                  {todayOrders.length === 0
                    ? "Todavía no hay ventas hoy."
                    : `${todayOrders.length} pedido(s) · Total ${formatMoney(todayTotal)}`}
                </p>
                {renderOrderList(todayOrders)}
              </>
            ) : null}
          </>
        )}
      </>
    );
  }

  function renderHistorial() {
    return (
      <>
        <label className="field">
          <span>Fecha</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="dd/mm/aa"
            value={formatHistorialDraft(historialDigits)}
            onChange={(event) => setHistorialDigits(event.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        </label>

        {allOrdersError && <p className="message message-error">{allOrdersError}</p>}
        {allOrdersLoading && <p className="message">Cargando…</p>}
        {!allOrdersLoading && !allOrdersError && historialOrders !== null && (
          <>
            <p className="message message-ok">
              {historialOrders.length === 0
                ? "No hay ventas esa fecha."
                : `${historialOrders.length} pedido(s) · Total ${formatMoney(historialTotal)}`}
            </p>
            {renderOrderList(historialOrders)}
          </>
        )}
      </>
    );
  }
}
