import React from "react";
import { safePayrollNumber } from "@/lib/payrollUtils";
import { payslipDisbursementItems } from "@/lib/loanDisbursement";

const fmtDate = (value) => {
  if (!value) return "—";
  const [y, m, d] = String(value).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : "—";
};

// Desembolso de préstamo (capital entregado), separado de la remuneración y de la
// cuota descontada. Si la modalidad es "Entregado fuera de planilla" solo informa.
export default function PayslipDisbursementBlock({ payslip }) {
  const items = payslipDisbursementItems(payslip);
  if (items.length === 0) return null;

  return (
    <div className="px-5 py-3 border-b border-slate-200">
      <div className="text-xs font-bold text-slate-700 mb-2 uppercase tracking-wide">Desembolso de Préstamo</div>
      <table className="w-full text-xs border-collapse">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-slate-300 px-2 py-1 w-24 text-center">Fecha</th>
            <th className="border border-slate-300 px-2 py-1 text-left">Modalidad</th>
            <th className="border border-slate-300 px-2 py-1 w-28 text-right">Capital S/.</th>
            <th className="border border-slate-300 px-2 py-1 text-left">Efecto en el pago</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => (
            <tr key={idx}>
              <td className="border border-slate-200 px-2 py-1 text-center">{fmtDate(item.date)}</td>
              <td className="border border-slate-200 px-2 py-1">{item.method}</td>
              <td className="border border-slate-200 px-2 py-1 text-right font-semibold text-slate-800">
                S/ {Math.abs(safePayrollNumber(item.amount)).toFixed(2)}
              </td>
              <td className="border border-slate-200 px-2 py-1 text-slate-600">
                {item.includes_in_payment ? "Se suma al total a entregar" : "Informativo: no se suma al neto"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}