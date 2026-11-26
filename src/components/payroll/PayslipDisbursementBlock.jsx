import React from "react";
import { safePayrollNumber } from "@/lib/payrollUtils";
import { LOAN_DISBURSEMENT_CODE } from "@/lib/loanPayroll";
import { payslipDisbursementItems, disbursementEffectLabel, disbursementMeansLabel } from "@/lib/loanDisbursement";

const fmtDate = (value) => {
  if (!value) return "—";
  const [y, m, d] = String(value).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : "—";
};

// Entrega del capital de un préstamo: concepto informativo de la boleta, separado
// de la remuneración y de la cuota descontada. Identifica el medio, la entidad y
// el sustento con los que salió el dinero.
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
            <th className="border border-slate-300 px-2 py-1 text-left">Efecto en el pago</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => (
            <tr key={idx}>
              <td className="border border-slate-200 px-2 py-1 text-center font-mono">{LOAN_DISBURSEMENT_CODE}</td>
              <td className="border border-slate-200 px-2 py-1">PRÉSTAMO</td>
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
        El capital entregado no forma parte de la remuneración ni de los descuentos. La cuota descontada figura en la sección de descuentos con su propio código.
      </p>
    </div>
  );
}