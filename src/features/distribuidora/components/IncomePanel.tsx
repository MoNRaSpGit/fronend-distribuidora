import { useRef, useState } from "react";
import { formatMoney } from "../distribuidora.shared";

// Panel de control de Ventas (04/12/2026, pedido explicito): Ingresos (lo que
// entro bruto) y al lado la Ganancia, que es un % de esa venta (30% de base).
// El % se cambia DEJANDO APRETADO el cuadro de Ganancia -> "Editar".
// El % se guarda en este dispositivo (lo maneja OficinaPage con loadMargin/saveMargin).
const MARGIN_KEY = "distribuidora.marginPercent";
const DEFAULT_MARGIN = 30;
const QUICK = [10, 15, 20, 25, 30, 35];
const HOLD_MS = 550;

export function loadMargin(): number {
  const saved = Number(localStorage.getItem(MARGIN_KEY));
  return saved > 0 && saved <= 100 ? saved : DEFAULT_MARGIN;
}

export function saveMargin(value: number) {
  localStorage.setItem(MARGIN_KEY, String(value));
}

export function profitOf(amount: number, margin: number) {
  return Math.round((amount * margin) / 100);
}

// label: "Ingresos de hoy" / "de la semana" / "de diciembre"; sub: una linea chica opcional (ej. "Hoy").
type Props = { label: string; total: number; sub?: { label: string; total: number }; margin: number; onMarginChange: (margin: number) => void };

export function IncomePanel({ label, total, sub, margin, onMarginChange }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const timer = useRef<number | null>(null);

  const profit = (amount: number) => profitOf(amount, margin);

  function startHold() {
    cancelHold();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (navigator.vibrate) navigator.vibrate(30);
      setMenuOpen(true);
    }, HOLD_MS);
  }

  function cancelHold() {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }

  function openEditor() {
    setMenuOpen(false);
    setDraft(String(margin));
    setEditing(true);
  }

  function save(value: number) {
    if (!(value > 0 && value <= 100)) return;
    const rounded = Math.round(value * 10) / 10;
    onMarginChange(rounded);
    setEditing(false);
  }

  return (
    <div className="income-panel">
      <div className="income-tile">
        <span className="income-label">{label}</span>
        <strong className="income-value">{formatMoney(total)}</strong>
        {sub ? <small className="income-sub">{sub.label} {formatMoney(sub.total)}</small> : null}
      </div>

      <div
        className="income-tile income-tile-profit"
        role="button"
        tabIndex={0}
        aria-label={`Ganancia ${margin}%. Dejá apretado para editar el porcentaje.`}
        onPointerDown={startHold}
        onPointerUp={cancelHold}
        onPointerLeave={cancelHold}
        onPointerCancel={cancelHold}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Enter") setMenuOpen(true);
        }}
      >
        <span className="income-label">Ganancia ({margin}%)</span>
        <strong className="income-value">{formatMoney(profit(total))}</strong>
        {sub ? <small className="income-sub">{sub.label} {formatMoney(profit(sub.total))}</small> : null}

        {menuOpen ? (
          <div className="income-menu" onPointerDown={(event) => event.stopPropagation()}>
            <button type="button" onClick={openEditor}>
              ✏️ Editar porcentaje
            </button>
            <button type="button" onClick={() => setMenuOpen(false)}>
              Cancelar
            </button>
          </div>
        ) : null}
      </div>

      {editing ? (
        <div className="modal-backdrop no-print" role="presentation" onClick={() => setEditing(false)}>
          <div className="modal income-modal" role="dialog" aria-modal="true" aria-labelledby="income-modal-title" onClick={(event) => event.stopPropagation()}>
            <h3 id="income-modal-title">Porcentaje de ganancia</h3>
            <div className="income-quick">
              {QUICK.map((value) => (
                <button key={value} type="button" className={value === margin ? "is-active" : ""} onClick={() => save(value)}>
                  {value}%
                </button>
              ))}
            </div>
            <label className="field">
              <span>Otro</span>
              <input type="number" inputMode="decimal" min={1} max={100} value={draft} onChange={(event) => setDraft(event.target.value.slice(0, 5))} />
            </label>
            <div className="modal-actions">
              <button type="button" className="button button-secondary" onClick={() => setEditing(false)}>
                Cancelar
              </button>
              <button type="button" className="button button-primary" disabled={!(Number(draft) > 0 && Number(draft) <= 100)} onClick={() => save(Number(draft))}>
                Guardar
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
