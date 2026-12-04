import { useEffect, useState, type ReactNode } from "react";
import { fetchDailyTotals, type DailyTotal } from "../distribuidora.client";
import { formatMoney } from "../distribuidora.shared";
import { IncomePanel, profitOf } from "./IncomePanel";

// Ventas > Mes (04/12/2026, pedido: "muy similar al de EME"): selector de mes,
// Ingresos + Ganancia del mes y las semanas desplegables con sus dias.
// Semana 1 = dias 1-7, 2 = 8-14, 3 = 15-21, 4 = 22 en adelante (como EME/Joker).
// Los totales vienen sumados del servidor (sin el tope de 200 pedidos).
const MONTH_NAMES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

// chart: la grafica de la SEMANA (lunes a hoy), va abajo de los totales del mes.
type Props = { margin: number; onMarginChange: (margin: number) => void; chart?: ReactNode };

export function MonthSales({ margin, onMarginChange, chart }: Props) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth());
  const [rows, setRows] = useState<DailyTotal[] | null>(null);
  const [error, setError] = useState("");
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth();
  const [openWeeks, setOpenWeeks] = useState<Set<number>>(() => new Set([Math.min(4, Math.ceil(now.getDate() / 7))]));

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setError("");
    fetchDailyTotals(`${year}-${String(month + 1).padStart(2, "0")}`)
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "No se pudieron cargar las ventas del mes.");
      });
    return () => {
      cancelled = true;
    };
  }, [year, month]);

  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const perDay = Array.from({ length: daysInMonth }, (_, index) => {
    const day = index + 1;
    const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const ofDay = (rows ?? []).filter((row) => row.date === key);
    return {
      day,
      weekday: WEEKDAYS[new Date(year, month, day).getDay()],
      date: `${String(day).padStart(2, "0")}/${String(month + 1).padStart(2, "0")}`,
      count: ofDay.reduce((sum, row) => sum + row.count, 0),
      total: ofDay.reduce((sum, row) => sum + row.total, 0)
    };
  });
  const monthTotal = perDay.reduce((sum, item) => sum + item.total, 0);
  const weeks = [1, 2, 3, 4].map((number) => {
    const days = perDay.filter((item) => Math.min(4, Math.ceil(item.day / 7)) === number);
    return { number, days, total: days.reduce((sum, item) => sum + item.total, 0), count: days.reduce((sum, item) => sum + item.count, 0) };
  });

  function shiftMonth(delta: number) {
    const date = new Date(year, month + delta, 1);
    setYear(date.getFullYear());
    setMonth(date.getMonth());
    setOpenWeeks(new Set([1]));
  }

  function toggleWeek(number: number) {
    setOpenWeeks((current) => {
      const next = new Set(current);
      if (next.has(number)) next.delete(number);
      else next.add(number);
      return next;
    });
  }

  return (
    <div className="month-sales">
      <div className="month-selector">
        <button type="button" onClick={() => shiftMonth(-1)} aria-label="Mes anterior">
          ‹
        </button>
        <h3>
          {MONTH_NAMES[month]} {year}
        </h3>
        <button type="button" onClick={() => shiftMonth(1)} disabled={isCurrentMonth} aria-label="Mes siguiente">
          ›
        </button>
      </div>

      {error ? <p className="message message-error">{error}</p> : null}
      {!rows && !error ? <p className="message">Cargando el mes…</p> : null}

      {rows ? (
        <>
          <IncomePanel label={`Ingresos de ${MONTH_NAMES[month].toLowerCase()}`} total={monthTotal} margin={margin} onMarginChange={onMarginChange} />
          {chart}

          {weeks.map((week) => {
            const open = openWeeks.has(week.number);
            return (
              <div key={week.number} className="month-week">
                <button type="button" className="month-week-head" onClick={() => toggleWeek(week.number)} aria-expanded={open}>
                  <span className="month-week-arrow">{open ? "▾" : "▸"}</span>
                  <strong>Semana {week.number}</strong>
                  <span className="month-week-totals">
                    <b>{formatMoney(week.total)}</b>
                    <small>+{formatMoney(profitOf(week.total, margin))}</small>
                  </span>
                </button>
                {open ? (
                  <table className="month-table">
                    <thead>
                      <tr>
                        <th>Día</th>
                        <th className="num">Pedidos</th>
                        <th className="num">Ingresos</th>
                        <th className="num">Ganancia</th>
                      </tr>
                    </thead>
                    <tbody>
                      {week.days.map((item) => (
                        <tr key={item.day} className={item.total === 0 ? "is-empty" : undefined}>
                          <td>
                            {item.weekday.slice(0, 3)} {item.date}
                          </td>
                          <td className="num">{item.count || "-"}</td>
                          <td className="num">{item.total > 0 ? formatMoney(item.total) : "-"}</td>
                          <td className="num month-profit">{item.total > 0 ? formatMoney(profitOf(item.total, margin)) : "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </div>
            );
          })}
        </>
      ) : null}
    </div>
  );
}
