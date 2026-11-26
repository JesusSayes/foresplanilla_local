import React from "react";
import { safePayrollNumber } from "@/lib/payrollUtils";
import { capitalIncludedInNet, payslipDisbursementItems, disbursementEffectLabel, disbursementMeansLabel } from "@/lib/loanDisbursement";

const fmtDate = (value) => {
  if (!value) return "—";
  const [y, m, d] = String(value).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : "—";
};

// Entrega del capital de un préstamo: se muestra con el código y la descripción del
// concepto asociado en el catálogo, junto con el medio, la entidad, el sustento y el
// estado de la entrega. El capital ya forma parte de los ingresos y del neto de la
// boleta: este bloque no vuelve a sumarlo.
export default function PayslipDisbursementBlock({ payslip }) {
  const items = payslipDisbursementItems(payslip);
  if (items.length === 0) return null;

  return (
    <div className="px-5 py-3 border-b border-slate-200">
      <div className="text-xs font-bold text-slate-700 mb-2 uppercase tracking-wide">Entrega de Préstamo (capital)</div>
      <table className="w-full text-xs border-collapse">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-slate-300 px-2 py-1 w-16 text-center">Código</th>
            <th className="border border-slate-300 px-2 py-1 text-left">Concepto</th>
            <th className="border border-slate-300 px-2 py-1 w-24 text-center">Fecha</th>
            <th className="border border-slate-300 px-2 py-1 text-left">Medio / Entidad</th>
            <th className="border border-slate-300 px-2 py-1 text-left">Referencia</th>
            <th className="border border-slate-300 px-2 py-1 w-28 text-right">Capital S/.</th>
            <th className="border border-slate-300 px-2 py-1 text-left">Estado de entrega</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => (
            <tr key={idx}>
              <td className="border border-slate-200 px-2 py-1 text-center font-mono">{item.concept_code || "—"}</td>
              <td className="border border-slate-200 px-2 py-1">{item.concept_name || "PRÉSTAMO"}</td>
              <td className="border border-slate-200 px-2 py-1 text-center">{fmtDate(item.date)}</td>
              <td className="border border-slate-200 px-2 py-1">{disbursementMeansLabel(item) || "—"}</td>
              <td className="border border-slate-200 px-2 py-1">{item.reference || "—"}</td>
              <td className="border border-slate-200 px-2 py-1 text-right font-semibold text-slate-800">
                S/ {Math.abs(safePayrollNumber(item.amount)).toFixed(2)}
              </td>
              <td className="border border-slate-200 px-2 py-1 text-slate-600">
                {disbursementEffectLabel(item)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[11px] text-slate-500 mt-2">
        {capitalIncludedInNet(payslip)
          ? "El capital figura como ingreso y está incluido en el neto. Confirmar su entrega solo modifica el saldo pendiente."
          : "Registro histórico: se conserva el efecto original del capital en el pago de esta boleta."}
        {" "}La cuota figura en descuentos con su propio concepto.
      </p>
    </div>
  );
}